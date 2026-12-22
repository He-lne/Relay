import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { api, authKeyFor, db, newClient, PASSWORD, register } from "./helpers";

const cipher = (n = 0) => `e2e1.${"A".repeat(16)}.${"B".repeat(22 + n)}`;

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM guild_members"),
    db.prepare("DELETE FROM guilds"),
    db.prepare("DELETE FROM users"),
  ]);
});

async function setup() {
  const [owner, friend, stranger] = [await register("owner"), await register("friend"), await register("stranger")];
  const created = await api(owner, "POST", "/api/guilds", { name: "Study group" });
  const guildId = created.body.guild.id as string;
  await api(owner, "POST", `/api/guilds/${guildId}/members`, { username: "friend" });
  const channels = await api(owner, "GET", `/api/guilds/${guildId}/channels`);
  return { owner, friend, stranger, guildId, channelId: channels.body.channels[0].id as string };
}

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
      ["GET", `/api/guilds/${guildId}/channels/${channelId}/messages`, undefined],
      ["POST", `/api/guilds/${guildId}/channels/${channelId}/messages`, { body: cipher() }],
      ["POST", `/api/guilds/${guildId}/channels`, { name: "x" }],
    ] as const) {
      expect((await api(stranger, m, p, b)).status, `${m} ${p}`).toBe(404);
    }
    expect((await api(newClient(), "GET", "/api/guilds")).status).toBe(401);
  });

  it("only the owner adds members and creates channels", async () => {
    const { friend, guildId } = await setup();
    expect((await api(friend, "POST", `/api/guilds/${guildId}/channels`, { name: "random" })).status).toBe(403);
    expect((await api(friend, "POST", `/api/guilds/${guildId}/members`, { username: "stranger" })).status).toBe(403);
  });
});

describe("guild messages", () => {
  it("stores ciphertext only and pages newest-first", async () => {
    const { owner, friend, guildId, channelId } = await setup();
    const url = `/api/guilds/${guildId}/channels/${channelId}/messages`;
    expect((await api(owner, "POST", url, { body: "plain text" })).status).toBe(400);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await api(i % 2 ? friend : owner, "POST", url, { body: cipher(i) });
      expect(r.status).toBe(201);
      ids.push(r.body.message.id);
    }
    const page = await api(friend, "GET", `${url}?limit=3`);
    expect(page.body.messages.map((m: any) => m.id)).toEqual([ids[4], ids[3], ids[2]]);
    const older = await api(friend, "GET", `${url}?limit=3&before=${ids[2]}`);
    expect(older.body.messages.map((m: any) => m.id)).toEqual([ids[1], ids[0]]);
  });

  it("only the author edits or deletes; deleting keeps no body", async () => {
    const { owner, friend, guildId, channelId } = await setup();
    const url = `/api/guilds/${guildId}/channels/${channelId}/messages`;
    const sent = await api(friend, "POST", url, { body: cipher() });
    const mid = sent.body.message.id;
    expect((await api(owner, "PATCH", `${url}/${mid}`, { body: cipher(1) })).status).toBe(403);
    expect((await api(friend, "PATCH", `${url}/${mid}`, { body: cipher(1) })).status).toBe(200);
    expect((await api(owner, "DELETE", `${url}/${mid}`)).status).toBe(403);
    expect((await api(friend, "DELETE", `${url}/${mid}`)).status).toBe(200);
    expect((await api(owner, "GET", url)).body.messages).toHaveLength(0);
  });

  it("reactions are one compact blob per message and toggle per user", async () => {
    const { owner, friend, guildId, channelId } = await setup();
    const url = `/api/guilds/${guildId}/channels/${channelId}/messages`;
    const mid = (await api(owner, "POST", url, { body: cipher() })).body.message.id;
    await api(owner, "POST", `${url}/${mid}/reactions`, { emoji: "👍" });
    await api(friend, "POST", `${url}/${mid}/reactions`, { emoji: "👍" });
    let m = (await api(owner, "GET", url)).body.messages[0];
    expect(m.reactions).toEqual({ "👍": [owner.userId, friend.userId].sort() });
    await api(friend, "POST", `${url}/${mid}/reactions`, { emoji: "👍" });
    m = (await api(owner, "GET", url)).body.messages[0];
    expect(m.reactions).toEqual({ "👍": [owner.userId] });
  });

  it("read state keeps one row per user and channel and never moves backwards", async () => {
    const { owner, friend, guildId, channelId } = await setup();
    const url = `/api/guilds/${guildId}/channels/${channelId}`;
    const a = (await api(owner, "POST", `${url}/messages`, { body: cipher() })).body.message.id;
    const b = (await api(owner, "POST", `${url}/messages`, { body: cipher(1) })).body.message.id;
    expect((await api(friend, "POST", `${url}/read`, { messageId: b })).status).toBe(200);
    await api(friend, "POST", `${url}/read`, { messageId: a });
    const ch = (await api(friend, "GET", `/api/guilds/${guildId}/channels`)).body.channels[0];
    expect(ch.lastReadId).toBe(b);
    expect(ch.unread).toBe(0);
  });
});

describe("guild live events", () => {
  it("members get new messages and typing over the socket; outsiders cannot connect", async () => {
    const { owner, friend, stranger, guildId, channelId } = await setup();
    const open = async (c: typeof owner) => {
      const res = await SELF.fetch(`https://relay.test/api/guilds/${guildId}/ws`, {
        headers: { Upgrade: "websocket", Origin: "https://relay.test", Cookie: c.cookie, "CF-Connecting-IP": c.ip },
      });
      return res;
    };
    expect((await open(stranger)).status).toBe(404);
    const res = await open(friend);
    const ws = res.webSocket!;
    ws.accept();
    const events: any[] = [];
    ws.addEventListener("message", (e) => events.push(JSON.parse(e.data as string)));
    await api(owner, "POST", `/api/guilds/${guildId}/channels/${channelId}/messages`, { body: cipher() });
    await new Promise((r) => setTimeout(r, 100));
    expect(events.some((e) => e.type === "message" && e.message.authorId === owner.userId)).toBe(true);
    ws.close();
  });
});

describe("your data in guilds", () => {
  it("exports only your own ciphertext, as a record of what you wrote", async () => {
    const { owner, friend, guildId, channelId } = await setup();
    const url = `/api/guilds/${guildId}/channels/${channelId}/messages`;
    const theirs = `e2e1.${"A".repeat(16)}.${"Z".repeat(30)}`;
    await api(owner, "POST", url, { body: theirs });
    await api(friend, "POST", url, { body: cipher(4) });
    const res = await api(friend, "GET", "/api/account/export");
    expect(res.status).toBe(200);
    const g = res.body.guilds.find((x: any) => x.id === guildId);
    expect(g.messages).toHaveLength(1);
    expect(g.messages[0].ciphertext).toBe(cipher(4));
    expect(JSON.stringify(res.body)).not.toContain(theirs);
  });

  it("deleting an account keeps the conversation, anonymizes the author and hands the server over", async () => {
    const { owner, friend, guildId, channelId } = await setup();
    const url = `/api/guilds/${guildId}/channels/${channelId}/messages`;
    const mid = (await api(owner, "POST", url, { body: cipher() })).body.message.id;
    await api(friend, "POST", `${url}/${mid}/reactions`, { emoji: "👍" });
    const del = await api(owner, "DELETE", "/api/account", { authKey: await authKeyFor(PASSWORD) });
    expect(del.status).toBe(200);
    const msgs = (await api(friend, "GET", url)).body.messages;
    expect(msgs).toHaveLength(1);
    expect(msgs[0].authorId).toMatch(/^deleted:/);
    expect(msgs[0].authorId).not.toBe(owner.userId);
    const owned = await db
      .prepare("SELECT owner_id FROM guilds WHERE id = ?1")
      .bind(guildId)
      .first<{ owner_id: string }>();
    expect(owned!.owner_id).toBe(friend.userId);
  });

  it("deleting the last member deletes the server and its media", async () => {
    const owner = await register("solo");
    const guildId = (await api(owner, "POST", "/api/guilds", { name: "Solo" })).body.guild.id;
    expect((await api(owner, "DELETE", "/api/account", { authKey: await authKeyFor(PASSWORD) })).status).toBe(200);
    const left = await db
      .prepare("SELECT COUNT(*) AS n FROM guilds WHERE id = ?1")
      .bind(guildId)
      .first<{ n: number }>();
    expect(left!.n).toBe(0);
  });
});

describe("guild abuse limits", () => {
  it("reactions are rate limited like messages", async () => {
    const { owner, guildId, channelId } = await setup();
    const url = `/api/guilds/${guildId}/channels/${channelId}/messages`;
    const mid = (await api(owner, "POST", url, { body: cipher() })).body.message.id;
    const codes: number[] = [];
    for (let i = 0; i < 12; i++)
      codes.push((await api(owner, "POST", `${url}/${mid}/reactions`, { emoji: "👍" })).status);
    expect(codes).toContain(429);
  });

  it("stops accepting messages once the day budget is used up", async () => {
    const { owner, guildId, channelId } = await setup();
    await db.prepare("DELETE FROM usage_daily").run();
    await db
      .prepare("INSERT INTO usage_daily (day, messages, r2_puts, upload_bytes) VALUES (?1, ?2, 0, 0)")
      .bind(new Date().toISOString().slice(0, 10), 8000)
      .run();
    const res = await api(owner, "POST", `/api/guilds/${guildId}/channels/${channelId}/messages`, { body: cipher() });
    expect(res.status).toBe(429);
    await db.prepare("DELETE FROM usage_daily").run();
  });
});
