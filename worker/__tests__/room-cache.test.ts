import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRoom } from "../room";
import { acceptedDm, api, connectRoom, db, type Client, register } from "./helpers";

const rooms = (env as unknown as { CHAT_ROOM: DurableObjectNamespace<ChatRoom> }).CHAT_ROOM;
const stubFor = (roomId: string): any => rooms.get(rooms.idFromName(roomId));
// Loosely typed on purpose: the generic RPC types recurse too deeply for the test helpers.
const inRoom = runInDurableObject as unknown as (stub: unknown, fn: (o: any) => unknown) => Promise<any>;
const cached = (roomId: string) => inRoom(stubFor(roomId), (o: any) => o.state !== null);

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM messages"),
    db.prepare("DELETE FROM rooms"),
    db.prepare("DELETE FROM users"),
    db.prepare("DELETE FROM blocks"),
  ]);
});

let n = 0;
type Conn = Awaited<ReturnType<typeof connectRoom>>;

/** Sends one text message and resolves with the room's answer ("ok" when it was broadcast, else the error text). */
async function send(conn: Conn, body = "hello"): Promise<string> {
  const id = `c${++n}`;
  conn.ws!.send(JSON.stringify({ type: "send", clientId: id, body }));
  const ev = await conn.waitFor((e) => e.clientId === id || (e.type === "message" && e.message?.clientId === id));
  if (!ev) return "timeout";
  return ev.type === "error" ? ev.message : "ok";
}

async function group(owner: Client, others: Client[]): Promise<string> {
  for (const o of others) await acceptedDm(owner, o);
  const res = await api(owner, "POST", "/api/groups", { name: "Team", memberIds: others.map((o) => o.userId) });
  expect(res.status).toBe(201);
  return res.body.room.id;
}

/** A group with an admin, one member, and a warm cache (the member has sent once). */
async function warmGroup(tag = "") {
  const [boss, mia] = [await register(`boss${tag}`), await register(`mia${tag}`)];
  const roomId = await group(boss, [mia]);
  const wm = await connectRoom(mia, roomId);
  expect(await send(wm)).toBe("ok");
  expect(await cached(roomId)).toBe(true);
  return { boss, mia, roomId, wm };
}

describe("per-send cache in the chat room", () => {
  it("serves repeat sends from memory (no D1 reads besides the insert)", async () => {
    const { roomId, wm } = await warmGroup();
    const statements: string[] = [];
    await inRoom(stubFor(roomId), (o: any) => {
      const db = o.env.DB as D1Database;
      const prepare = db.prepare.bind(db);
      db.prepare = (q: string) => (statements.push(q.replace(/\s+/g, " ").slice(0, 40)), prepare(q));
    });
    expect(await send(wm, "second")).toBe("ok");
    // The push device lookup for an offline recipient is a read by design (one query per send, only when someone is offline).
    const reads = statements.filter((s) => /^\s*SELECT/i.test(s) && !/userId, endpoint, p256/.test(s));
    expect(reads).toEqual([]);
  });

  it("a removed member cannot send on their open socket", async () => {
    const { boss, mia, roomId, wm } = await warmGroup();
    const res = await api(boss, "DELETE", `/api/rooms/${roomId}/members/${mia.userId}`);
    expect(res.status).toBe(200);
    expect(await cached(roomId)).toBe(false);
    expect(await send(wm)).not.toBe("ok");
  });

  it("membersChanged() makes the room re-read membership; the TTL does the same on its own", async () => {
    const { mia, roomId, wm } = await warmGroup();
    await db.prepare("DELETE FROM room_members WHERE room_id = ?1 AND user_id = ?2").bind(roomId, mia.userId).run();
    expect(await send(wm)).toBe("ok"); // stale on purpose: nobody told the room
    await stubFor(roomId).membersChanged();
    expect(await send(wm)).toMatch(/not in this chat/);

    const second = await warmGroup("2");
    await db
      .prepare("DELETE FROM room_members WHERE room_id = ?1 AND user_id = ?2")
      .bind(second.roomId, second.mia.userId)
      .run();
    const real = Date.now();
    const spy = vi.spyOn(Date, "now").mockImplementation(() => real + 61_000);
    try {
      expect(await send(second.wm)).toMatch(/not in this chat/);
    } finally {
      spy.mockRestore();
    }
  });

  it("a member added by an admin can send straight away", async () => {
    const { boss, roomId } = await warmGroup();
    const zed = await register("zed");
    await acceptedDm(boss, zed);
    const wz = await connectRoom(zed, roomId).catch(() => null);
    expect(wz?.status).toBe(404); // not a member yet
    expect((await api(boss, "POST", `/api/rooms/${roomId}/members`, { userIds: [zed.userId] })).status).toBe(200);
    expect(await cached(roomId)).toBe(false);
    const w2 = await connectRoom(zed, roomId);
    expect(await send(w2)).toBe("ok");
  });

  it("joining by invite link invalidates the cache", async () => {
    const { boss, roomId } = await warmGroup();
    const invite = await api(boss, "POST", `/api/rooms/${roomId}/invite`);
    const code = invite.body.room.inviteCode as string;
    const zed = await register("zed");
    expect(await cached(roomId)).toBe(true);
    expect((await api(zed, "POST", `/api/invite/${code}`)).status).toBe(200);
    expect(await cached(roomId)).toBe(false);
    expect(await send(await connectRoom(zed, roomId))).toBe("ok");
  });

  it("making someone admin / stepping down takes effect on the next send (admins-only)", async () => {
    const { boss, mia, roomId, wm } = await warmGroup();
    expect((await api(boss, "PATCH", `/api/rooms/${roomId}`, { adminsOnly: true })).status).toBe(200);
    expect(await send(wm)).toMatch(/Only admins/);
    expect(await cached(roomId)).toBe(true); // reloaded by the send above
    await api(boss, "PATCH", `/api/rooms/${roomId}/members/${mia.userId}`, { role: "admin" });
    expect(await send(wm)).toBe("ok");
    await api(boss, "PATCH", `/api/rooms/${roomId}/members/${mia.userId}`, { role: "member" });
    expect(await send(wm)).toMatch(/Only admins/);
    await api(boss, "PATCH", `/api/rooms/${roomId}`, { adminsOnly: false });
    expect(await send(wm)).toBe("ok");
  });

  it("slow mode blocks a second send inside the window, admins are exempt, turning it off frees it", async () => {
    const { boss, roomId, wm } = await warmGroup();
    await api(boss, "PATCH", `/api/rooms/${roomId}`, { slowModeMs: 30_000 });
    // Their last message was a moment ago, so they have to wait.
    expect(await send(wm)).toMatch(/Slow mode is on/);
    const wb = await connectRoom(boss, roomId);
    expect(await send(wb)).toBe("ok");
    expect(await send(wb)).toBe("ok");
    await api(boss, "PATCH", `/api/rooms/${roomId}`, { slowModeMs: 0 });
    expect(await send(wm)).toBe("ok");
  });

  it("muting a chat invalidates the cache", async () => {
    const { mia, roomId } = await warmGroup();
    const res = await api(mia, "PATCH", `/api/rooms/${roomId}/prefs`, { mutedUntil: Date.now() + 3_600_000 });
    expect(res.status).toBe(200);
    expect(await cached(roomId)).toBe(false);
  });

  it("Do Not Disturb invalidates every chat the person is in", async () => {
    const { mia, roomId } = await warmGroup();
    expect((await api(mia, "PATCH", "/api/account", { settings: { presence: "dnd" } })).status).toBe(200);
    expect(await cached(roomId)).toBe(false);
  });

  it("a block stops the blocked person at once on an open socket, an unblock frees them", async () => {
    const [a, b] = [await register("alice"), await register("bobby")];
    const roomId = await acceptedDm(a, b);
    const wa = await connectRoom(a, roomId);
    expect(await send(wa)).toBe("ok");
    expect(await cached(roomId)).toBe(true);
    await api(b, "POST", `/api/users/${a.userId}/block`);
    expect(await cached(roomId)).toBe(false);
    expect(await send(wa)).toMatch(/can't send/);
    await api(b, "POST", `/api/users/${a.userId}/unblock`);
    expect(await cached(roomId)).toBe(false);
    expect(await send(wa)).toBe("ok");
    // The person who is blocked blocking back counts too.
    await api(a, "POST", `/api/users/${b.userId}/block`);
    expect(await send(wa)).toMatch(/can't send/);
  });

  it("accepting a message request lets the requester send", async () => {
    const [a, b] = [await register("alice"), await register("bobby")];
    const res = await api(a, "POST", "/api/rooms/dm", { username: "bobby" });
    const roomId = res.body.room.id as string;
    const wa = await connectRoom(a, roomId);
    expect(await send(wa)).toMatch(/accepted/);
    await api(b, "POST", `/api/rooms/${roomId}/accept`);
    expect(await send(wa)).toBe("ok");
  });

  it("leaving a group invalidates the cache", async () => {
    const { mia, roomId, wm } = await warmGroup();
    expect((await api(mia, "DELETE", `/api/rooms/${roomId}/members/${mia.userId}`)).status).toBe(200);
    expect(await cached(roomId)).toBe(false);
    expect(await send(wm)).not.toBe("ok");
  });

  it("deleting the chat stops sends on open sockets", async () => {
    const { boss, roomId, wm } = await warmGroup();
    expect((await api(boss, "DELETE", `/api/rooms/${roomId}`)).status).toBe(200);
    expect(await send(wm)).not.toBe("ok");
  });

  it("an admin deleting an account invalidates the groups it was in", async () => {
    const { mia, roomId } = await warmGroup();
    const owner = await register("owner");
    await db.prepare("UPDATE users SET role = 'admin', super_admin = 1 WHERE id = ?1").bind(owner.userId).run();
    const res = await api(owner, "DELETE", `/api/admin/users/${mia.userId}`);
    expect(res.status).toBe(200);
    expect(await cached(roomId)).toBe(false);
  });

  it("an admin renaming a user invalidates their chats (mentions use the cached name)", async () => {
    const { mia, roomId } = await warmGroup();
    const owner = await register("owner");
    await db.prepare("UPDATE users SET role = 'admin', super_admin = 1 WHERE id = ?1").bind(owner.userId).run();
    const res = await api(owner, "PATCH", `/api/admin/users/${mia.userId}`, { username: "mia2" });
    expect(res.status).toBe(200);
    expect(await cached(roomId)).toBe(false);
  });
});
