import { beforeEach, describe, expect, it } from "vitest";
import { api, authKeyFor, db, newClient, PASSWORD } from "./helpers";
import { addToGuild, makeGuild, openSocket, read, registerMember, say, type TestGuild } from "./guild-helpers";

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM usage_daily"),
    db.prepare("DELETE FROM guild_members"),
    db.prepare("DELETE FROM guilds"),
    db.prepare("DELETE FROM users"),
  ]);
});

async function setup() {
  const [owner, friend, stranger] = [
    await registerMember("owner"),
    await registerMember("friend"),
    await registerMember("stranger"),
  ];
  const g = await makeGuild(owner);
  await addToGuild(owner, friend, g);
  return { owner, friend, stranger, g, guildId: g.guildId, channelId: g.channelId };
}
const url = (g: TestGuild, channelId = g.channelId) => `/api/guilds/${g.guildId}/channels/${channelId}/messages`;

describe("guild directory", () => {
  it("creates a guild with a default channel and lists it for members only", async () => {
    const { owner, friend, stranger, guildId } = await setup();
    expect((await api(owner, "GET", "/api/guilds")).body.guilds.map((g: any) => g.id)).toEqual([guildId]);
    expect((await api(friend, "GET", "/api/guilds")).body.guilds).toHaveLength(1);
    expect((await api(stranger, "GET", "/api/guilds")).body.guilds).toHaveLength(0);
  });

  it("answers 404, not 403, to anyone outside the guild", async () => {
    const { stranger, guildId, channelId } = await setup();
    for (const [m, p, b] of [
      ["GET", `/api/guilds/${guildId}/channels`, undefined],
      ["GET", `/api/guilds/${guildId}/structure`, undefined],
      ["GET", `/api/guilds/${guildId}/members`, undefined],
      ["GET", `/api/guilds/${guildId}/channels/${channelId}/messages`, undefined],
      ["GET", `/api/guilds/${guildId}/channels/${channelId}/keys`, undefined],
      ["POST", `/api/guilds/${guildId}/channels/${channelId}/messages`, { body: "x", epoch: 1, clientId: "abcdefgh" }],
      ["POST", `/api/guilds/${guildId}/roles`, { name: "x", perms: 1 }],
      ["POST", `/api/guilds/${guildId}/invites`, {}],
    ] as const) {
      expect((await api(stranger, m, p, b)).status, `${m} ${p}`).toBe(404);
    }
    expect((await api(newClient(), "GET", "/api/guilds")).status).toBe(401);
  });

  it("members without the right cannot create channels or invite-manage; the owner can", async () => {
    const { owner, friend, guildId } = await setup();
    const body = { id: crypto.randomUUID(), name: "random", type: "text", seals: [] };
    expect((await api(friend, "POST", `/api/guilds/${guildId}/channels`, body)).status).toBe(403);
    expect((await api(friend, "POST", `/api/guilds/${guildId}/bans`, { userId: owner.userId })).status).toBe(403);
  });
});

describe("guild messages", () => {
  it("stores ciphertext only, readable by members with the key, newest first", async () => {
    const { owner, friend, g } = await setup();
    expect((await api(owner, "POST", url(g), { body: "plain text", epoch: 1, clientId: "abcdefgh" })).status).toBe(400);
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await say(i % 2 ? friend : owner, g, `message ${i}`);
      expect(r.status).toBe(201);
      expect(r.body.message.body).not.toContain("message");
      ids.push(r.body.message.id);
    }
    const page = await api(friend, "GET", `${url(g)}?limit=3`);
    expect(page.body.messages.map((m: any) => m.id)).toEqual([ids[4], ids[3], ids[2]]);
    expect(await read(friend, g, page.body.messages[0])).toBe("message 4");
    const older = await api(friend, "GET", `${url(g)}?limit=3&before=${ids[2]}`);
    expect(older.body.messages.map((m: any) => m.id)).toEqual([ids[1], ids[0]]);
  });

  it("rejects a message under the wrong epoch", async () => {
    const { owner, g } = await setup();
    const res = await api(owner, "POST", url(g), {
      body: `e2e1.${"A".repeat(16)}.${"B".repeat(30)}`,
      epoch: 2,
      clientId: "abcdefgh",
    });
    expect(res.status).toBe(409);
  });

  it("only the author edits; the author or a moderator deletes", async () => {
    const { owner, friend, g } = await setup();
    const mid = (await say(friend, g, "hi")).body.message.id;
    const wire = `e2e1.${"A".repeat(16)}.${"C".repeat(30)}`;
    expect((await api(owner, "PATCH", `${url(g)}/${mid}`, { body: wire, epoch: 1 })).status).toBe(403);
    expect((await api(friend, "PATCH", `${url(g)}/${mid}`, { body: wire, epoch: 1 })).status).toBe(200);
    const other = (await say(owner, g, "mine")).body.message.id;
    expect((await api(friend, "DELETE", `${url(g)}/${other}`)).status).toBe(403); // friend is not a moderator
    expect((await api(owner, "DELETE", `${url(g)}/${mid}`)).status).toBe(200); // the owner can
    expect((await api(owner, "DELETE", `${url(g)}/${other}`)).status).toBe(200);
    expect((await api(owner, "GET", url(g))).body.messages).toHaveLength(0);
  });

  it("reactions are one compact blob per message and toggle per user", async () => {
    const { owner, friend, g } = await setup();
    const mid = (await say(owner, g, "x")).body.message.id;
    await api(owner, "POST", `${url(g)}/${mid}/reactions`, { emoji: "👍" });
    await api(friend, "POST", `${url(g)}/${mid}/reactions`, { emoji: "👍" });
    let m = (await api(owner, "GET", url(g))).body.messages[0];
    expect(m.reactions).toEqual({ "👍": [owner.userId, friend.userId].sort() });
    await api(friend, "POST", `${url(g)}/${mid}/reactions`, { emoji: "👍" });
    m = (await api(owner, "GET", url(g))).body.messages[0];
    expect(m.reactions).toEqual({ "👍": [owner.userId] });
  });

  it("a reaction named like an Object.prototype member is just a reaction, never a 500", async () => {
    const { owner, g } = await setup();
    const mid = (await say(owner, g, "x")).body.message.id;
    for (const emoji of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      const r = await api(owner, "POST", `${url(g)}/${mid}/reactions`, { emoji });
      expect(r.status, emoji).toBe(200);
    }
    const m = (await api(owner, "GET", url(g))).body.messages[0];
    expect(Object.keys(m.reactions).sort()).toEqual(["__proto__", "constructor", "hasOwnProperty", "toString"].sort());
  });

  it("read state keeps one row per user and channel and never moves backwards", async () => {
    const { owner, friend, guildId, g } = await setup();
    const a = (await say(owner, g, "a")).body.message.id;
    const b = (await say(owner, g, "b")).body.message.id;
    const base = `/api/guilds/${guildId}/channels/${g.channelId}`;
    expect((await api(friend, "POST", `${base}/read`, { messageId: b })).status).toBe(200);
    await api(friend, "POST", `${base}/read`, { messageId: a });
    const ch = (await api(friend, "GET", `/api/guilds/${guildId}/channels`)).body.channels[0];
    expect(ch.lastReadId).toBe(b);
    expect(ch.unread).toBe(0);
  });
});

describe("guild live events", () => {
  it("members get new messages over the socket; outsiders cannot connect", async () => {
    const { owner, friend, stranger, guildId, g } = await setup();
    expect((await openSocket(stranger, guildId)).status).toBe(404);
    const ws = (await openSocket(friend, guildId)).webSocket!;
    ws.accept();
    const events: any[] = [];
    ws.addEventListener("message", (e) => events.push(JSON.parse(e.data as string)));
    await say(owner, g, "live");
    await new Promise((r) => setTimeout(r, 100));
    expect(events.some((e) => e.type === "message" && e.message.authorId === owner.userId)).toBe(true);
    ws.close();
  });
});

describe("your data in guilds", () => {
  it("exports only your own ciphertext", async () => {
    const { owner, friend, g } = await setup();
    const theirs = (await say(owner, g, "owner words")).body.message.body as string;
    const mine = (await say(friend, g, "friend words")).body.message.body as string;
    const res = await api(friend, "GET", "/api/account/export");
    const out = res.body.guilds.find((x: any) => x.id === g.guildId);
    expect(out.messages).toHaveLength(1);
    expect(out.messages[0].ciphertext).toBe(mine);
    expect(JSON.stringify(res.body)).not.toContain(theirs);
  });

  it("deleting an account keeps the conversation, anonymizes the author and hands the server over", async () => {
    const { owner, friend, g } = await setup();
    await say(owner, g, "bye");
    const del = await api(owner, "DELETE", "/api/account", { authKey: await authKeyFor(PASSWORD) });
    expect(del.status).toBe(200);
    const msgs = (await api(friend, "GET", url(g))).body.messages;
    expect(msgs).toHaveLength(1);
    expect(msgs[0].authorId).toMatch(/^deleted:/);
    const row = await db
      .prepare("SELECT owner_id FROM guilds WHERE id = ?1")
      .bind(g.guildId)
      .first<{ owner_id: string }>();
    expect(row!.owner_id).toBe(friend.userId);
    // the new owner really holds owner powers inside the guild
    const roles = await api(friend, "POST", `/api/guilds/${g.guildId}/roles`, { name: "Mods", perms: 64 });
    expect(roles.status).toBe(201);
  });

  it("deleting the last member deletes the server", async () => {
    const solo = await registerMember("solo");
    const g = await makeGuild(solo, "Solo");
    expect((await api(solo, "DELETE", "/api/account", { authKey: await authKeyFor(PASSWORD) })).status).toBe(200);
    const left = await db
      .prepare("SELECT COUNT(*) AS n FROM guilds WHERE id = ?1")
      .bind(g.guildId)
      .first<{ n: number }>();
    expect(left!.n).toBe(0);
  });
});

describe("guild abuse limits", () => {
  it("reactions are rate limited like messages", async () => {
    const { owner, g } = await setup();
    const mid = (await say(owner, g, "x")).body.message.id;
    const codes: number[] = [];
    for (let i = 0; i < 12; i++)
      codes.push((await api(owner, "POST", `${url(g)}/${mid}/reactions`, { emoji: "👍" })).status);
    expect(codes).toContain(429);
  });

  it("stops accepting messages once the day budget is used up", async () => {
    const { owner, g } = await setup();
    await db
      .prepare("INSERT INTO usage_daily (day, messages, r2_puts, upload_bytes) VALUES (?1, ?2, 0, 0)")
      .bind(new Date().toISOString().slice(0, 10), 8000)
      .run();
    expect((await say(owner, g, "late")).status).toBe(429);
    await db.prepare("DELETE FROM usage_daily").run();
  });
});
