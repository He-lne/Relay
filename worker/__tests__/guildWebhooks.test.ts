import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Guild } from "../guild";
import { clearRefusals } from "../guilds-bots";
import { api } from "./helpers";
import { sayWith } from "./guild-mod-helpers";
import {
  allowPlain,
  base,
  callHook,
  connectMember,
  db,
  inGuild,
  makeHook,
  reset,
  setup,
  todayKey,
  waitFor,
} from "./bots-helpers";

beforeEach(async () => {
  await reset();
  await db.prepare("DELETE FROM site_settings WHERE key = 'bots'").run();
});

const messages = async (m: any, g: any) =>
  (await api(m, "GET", `${base(g)}/channels/${g.channelId}/messages`)).body.messages as any[];
const audit = async (m: any, g: any) => (await api(m, "GET", `${base(g)}/audit`)).body.entries as any[];

describe("creating webhooks", () => {
  it("needs manageWebhooks; the token is returned once and only its hash is stored", async () => {
    const { owner, boss, bob, g } = await setup();
    expect((await api(bob, "POST", `${base(g)}/webhooks`, { channelId: g.channelId, name: "x" })).status).toBe(403);
    const made = await api(boss, "POST", `${base(g)}/webhooks`, { channelId: g.channelId, name: "Deploys" });
    expect(made.status).toBe(201);
    const { token, path, webhook } = made.body;
    expect(path).toBe(`/api/hooks/${g.guildId}/${webhook.id}/${token}`);
    const secret = token.split(".")[0] as string;
    expect(secret).toHaveLength(43);
    const stored = await inGuild(g, (i) => i.sql.exec("SELECT * FROM webhooks").toArray());
    expect(JSON.stringify(stored)).not.toContain(secret);
    expect(stored[0].token_hash).toHaveLength(43);
    const list = await api(owner, "GET", `${base(g)}/webhooks`);
    expect(JSON.stringify(list.body)).not.toContain(secret);
    expect(list.body.webhooks[0]).not.toHaveProperty("tokenHash");
    expect((await api(bob, "GET", `${base(g)}/webhooks`)).status).toBe(403);
  });

  it("is capped at 10 per server, text channels only, name 1 to 32", async () => {
    const { boss, g } = await setup();
    expect((await api(boss, "POST", `${base(g)}/webhooks`, { channelId: g.channelId, name: "" })).status).toBe(400);
    expect(
      (await api(boss, "POST", `${base(g)}/webhooks`, { channelId: g.channelId, name: "x".repeat(33) })).status,
    ).toBe(400);
    expect((await api(boss, "POST", `${base(g)}/webhooks`, { channelId: crypto.randomUUID(), name: "a" })).status).toBe(
      404,
    );
    expect(
      (await api(boss, "POST", `${base(g)}/webhooks`, { channelId: g.channelId, name: "a", extra: 1 })).status,
    ).toBe(400);
    await inGuild(g, (i) =>
      i.sql.exec(
        "INSERT INTO channels (id, name, position, created_at, type) VALUES ('11111111-1111-4111-8111-111111111111','vc',9,0,'voice')",
      ),
    );
    expect(
      (await api(boss, "POST", `${base(g)}/webhooks`, { channelId: "11111111-1111-4111-8111-111111111111", name: "a" }))
        .status,
    ).toBe(400);
    for (let i = 0; i < 10; i++) await makeHook(boss, g, "h" + i);
    expect((await api(boss, "POST", `${base(g)}/webhooks`, { channelId: g.channelId, name: "eleven" })).status).toBe(
      400,
    );
  });

  it("audits create, rotate, delete and the channel flag without any token", async () => {
    const { owner, boss, g } = await setup();
    const h = await makeHook(boss, g);
    await allowPlain(boss, g);
    await api(boss, "POST", `${base(g)}/webhooks/${h.id}/rotate`);
    await api(boss, "DELETE", `${base(g)}/webhooks/${h.id}`);
    const rows = await audit(owner, g);
    for (const a of ["webhook.create", "webhook.rotate", "webhook.delete", "channel.plain"])
      expect(rows.map((r) => r.action)).toContain(a);
    expect(JSON.stringify(rows)).not.toContain(h.token.split(".")[0]);
  });
});

describe("the channel switch", () => {
  it("is off by default; only a channel manager flips it; a post to a channel with it off is 409", async () => {
    const { boss, bob, g } = await setup();
    const h = await makeHook(boss, g);
    const refused = await callHook(h.path, { content: "hi" });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/only accepts encrypted/);
    expect((await allowPlain(bob, g)).status).toBe(404);
    expect((await allowPlain(boss, g)).status).toBe(200);
    expect((await callHook(h.path, { content: "hi" })).status).toBe(201);
    const s = (await api(bob, "GET", `${base(g)}/structure`)).body.structure;
    expect(s.channels.find((c: any) => c.id === g.channelId).allowPlain).toBe(true);
    await allowPlain(boss, g, false);
    expect((await callHook(h.path, { content: "hi" })).status).toBe(409);
  });
});

describe("posting", () => {
  it("stores a plaintext-marked message under a synthetic author and broadcasts it", async () => {
    const { boss, bob, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g, "CI");
    const sock = await connectMember(bob, g);
    const r = await callHook(h.path, { content: "Build **passed**", username: "Jenkins" });
    expect(r.status).toBe(201);
    const [m] = await messages(bob, g);
    expect(m).toMatchObject({
      epoch: 0,
      plain: true,
      body: "Build **passed**",
      authorName: "Jenkins",
      authorId: `wh:${h.id}`,
    });
    expect(m.mentions).toEqual({ users: [], roles: [], everyone: false });
    expect(await waitFor(() => sock.frames.some((f) => f.type === "message" && f.message.plain))).toBe(true);
    sock.ws.close();
    // default name is the webhook's own
    await callHook(h.path, { content: "second" });
    expect((await messages(bob, g))[0].authorName).toBe("CI");
  });

  it("defangs mentions and writes no mention rows, so nobody is pinged", async () => {
    const { boss, bob, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    await callHook(h.path, { content: `hey @everyone <@${bob.userId}> <@&abc> <#chan>` });
    const [m] = await messages(bob, g);
    expect(m.body).not.toContain("@everyone");
    expect(m.body).not.toMatch(/<@|<#/);
    expect(await inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM mentions").one().n)).toBe(0);
    const ch = (await api(bob, "GET", `${base(g)}/structure`)).body.structure.channels.find(
      (c: any) => c.id === g.channelId,
    );
    expect(ch.mentions).toBe(0);
  });

  it("validates the body: type, size, unknown fields, lengths", async () => {
    const { boss, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    expect((await callHook(h.path, "plain text", { "Content-Type": "text/plain" })).status).toBe(415);
    expect((await callHook(h.path, { content: "x".repeat(4100) })).status).toBe(413);
    expect((await callHook(h.path, { content: "x".repeat(2001) })).status).toBe(400);
    expect((await callHook(h.path, { content: "   " })).status).toBe(400);
    expect((await callHook(h.path, { content: "ok", embeds: [] })).status).toBe(400);
    expect((await callHook(h.path, { content: "ok", username: "u".repeat(41) })).status).toBe(400);
    expect((await callHook(h.path, { content: "ok", username: "u".repeat(33) })).status).toBe(400);
    expect((await callHook(h.path, "{not json")).status).toBe(400);
    expect((await callHook(h.path, { content: "x".repeat(2000) })).status).toBe(201);
  });

  it("is a POST route that browsers cannot use: a cross-origin Origin is refused, GET is 405", async () => {
    const { boss, g } = await setup();
    const h = await makeHook(boss, g);
    expect((await callHook(h.path, { content: "x" }, { Origin: "https://evil.example" })).status).toBe(403);
    const get = await fetch_(h.path, "GET");
    expect(get).toBe(405);
  });
});

async function fetch_(path: string, method: string) {
  const { SELF } = await import("cloudflare:test");
  return (await SELF.fetch(`https://relay.test${path}`, { method })).status;
}

describe("tokens", () => {
  it("a garbage or tampered tag is refused in the Worker: no Durable Object is called", async () => {
    const { boss, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    const spy = vi.spyOn(Guild.prototype, "hookPost");
    const [secret, tag] = h.token.split(".");
    const flip = (s: string) => (s[0] === "A" ? "B" : "A") + s.slice(1);
    const bad = [
      `/api/hooks/${g.guildId}/${h.id}/${secret}.${flip(tag)}`,
      `/api/hooks/${g.guildId}/${h.id}/${flip(secret)}.${tag}`,
      `/api/hooks/${g.guildId}/${h.id}/nonsense`,
      `/api/hooks/${g.guildId}/${crypto.randomUUID()}/${h.token}`,
      `/api/hooks/${crypto.randomUUID()}/${h.id}/${h.token}`,
    ];
    for (const p of bad) {
      const r = await callHook(p, { content: "x" });
      expect(r.status, p).toBe(401);
    }
    expect(spy).not.toHaveBeenCalled();
    expect((await callHook(h.path, { content: "x" })).status).toBe(201);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("rotated, deleted and cross-wired tokens all answer the same 401, and repeats skip the Guild (negative cache)", async () => {
    const { boss, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    const rot = await api(boss, "POST", `${base(g)}/webhooks/${h.id}/rotate`);
    expect(rot.status).toBe(200);
    const spy = vi.spyOn(Guild.prototype, "hookPost");
    const a = await callHook(h.path, { content: "old" });
    const b = await callHook(h.path, { content: "old" });
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await callHook(rot.body.path, { content: "new" })).status).toBe(201);
    await api(boss, "DELETE", `${base(g)}/webhooks/${h.id}`);
    const gone = await callHook(rot.body.path, { content: "new" });
    expect(gone.status).toBe(401);
    expect(gone.body).toEqual(a.body);
    spy.mockRestore();
  });

  it("the Guild compares in constant time against the stored hash", async () => {
    const { sameSecret } = await import("../guild-bots");
    expect(sameSecret("abc", "abc")).toBe(true);
    expect(sameSecret("abc", "abd")).toBe(false);
    expect(sameSecret("abc", "abcd")).toBe(false);
    expect(sameSecret("", "")).toBe(true);
  });
});

describe("limits", () => {
  it("30 a minute per webhook with Retry-After", async () => {
    const { boss, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    for (let i = 0; i < 30; i++) expect((await callHook(h.path, { content: "m" + i })).status).toBe(201);
    const over = await callHook(h.path, { content: "one too many" });
    expect(over.status).toBe(429);
    expect(over.body.code).toBe("rate_minute");
    expect(over.headers.get("Retry-After")).toBe("60");
  });

  it("500 a day per webhook, 1000 a day per server, with Retry-After until midnight UTC", async () => {
    const { boss, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    await inGuild(g, (i) => i.botState.counters.set(`wh:${h.id}`, { day: todayKey(), n: 499, saved: 499 }));
    expect((await callHook(h.path, { content: "499" })).status).toBe(201);
    const full = await callHook(h.path, { content: "500" });
    expect(full.status).toBe(429);
    expect(full.body.code).toBe("rate_day");
    expect(Number(full.headers.get("Retry-After"))).toBeGreaterThanOrEqual(60);
    const h2 = await makeHook(boss, g, "second");
    await inGuild(g, (i) => i.botState.counters.set("guild-plain", { day: todayKey(), n: 1000, saved: 1000 }));
    expect((await callHook(h2.path, { content: "x" })).status).toBe(429);
  });

  it("3000 a day for the whole app, counted in the usage meter in batches", async () => {
    const { boss, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    await db
      .prepare("INSERT INTO usage_daily (day, messages, r2_puts, upload_bytes, plain_posts) VALUES (?1, 0, 0, 0, 3000)")
      .bind(todayKey())
      .run();
    await inGuild(g, (i) => (i.budget.at = 0));
    const r = await callHook(h.path, { content: "x" });
    expect(r.status).toBe(429);
    await db.prepare("DELETE FROM usage_daily").run();
    await inGuild(g, (i) => (i.budget.at = 0));
    clearRefusals(); // the Worker remembers a daily-cap answer until midnight
    expect((await callHook(h.path, { content: "x" })).status).toBe(201);
    await inGuild(g, (i) => i.flushUsage());
    const row = await db.prepare("SELECT plain_posts AS n FROM usage_daily").first<{ n: number }>();
    expect(row!.n).toBe(1);
  });

  it("counters are written on the first post after a wake, then only every 10th post, never per post", async () => {
    const { boss, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    const stored = () =>
      inGuild(g, (i) => i.sql.exec("SELECT v FROM meta WHERE k = ?1", `cnt:wh:${h.id}`).toArray()[0]?.v as string);
    await callHook(h.path, { content: "first" });
    expect(await stored()).toBe(`${todayKey()}:1`); // written at once: a sleeping object must not forget it
    for (let i = 0; i < 9; i++) await callHook(h.path, { content: "m" + i });
    expect(await stored()).toBe(`${todayKey()}:1`); // 10 posts so far, one write
    await callHook(h.path, { content: "eleventh" });
    expect(await stored()).toBe(`${todayKey()}:11`);
  });
});

describe("kill switch", () => {
  it("the app owner can turn webhooks and bots off for everyone", async () => {
    const { boss, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    const owner = await (await import("./bots-helpers")).registerMember("appowner");
    await db.prepare("UPDATE users SET role = 'admin', super_admin = 1 WHERE id = ?1").bind(owner.userId).run();
    expect((await api(owner, "PUT", "/api/admin/site", { bots: false })).status).toBe(200);
    const off = await callHook(h.path, { content: "x" });
    expect(off.status).toBe(503);
    expect(off.body.code).toBe("bots_off");
    expect((await api(owner, "PUT", "/api/admin/site", { bots: true })).status).toBe(200);
    expect((await callHook(h.path, { content: "x" })).status).toBe(201);
    void env;
  });
});

describe("the normal send path stays encrypted-only", () => {
  it("refuses epoch 0, plaintext bodies, and edits of a webhook's message", async () => {
    const { boss, bob, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    await callHook(h.path, { content: "from a hook" });
    const [m] = await messages(bob, g);
    const url = `${base(g)}/channels/${g.channelId}/messages`;
    expect((await api(bob, "POST", url, { body: "plain text", epoch: 0, clientId: "abcdefgh1" })).status).toBe(400);
    expect((await api(bob, "POST", url, { body: "plain text", epoch: 1, clientId: "abcdefgh2" })).status).toBe(400);
    expect((await api(bob, "PATCH", `${url}/${m.id}`, { body: "plain text", epoch: 1 })).status).toBe(403);
    expect((await sayWith(bob, g, "encrypted ok")).status).toBe(201);
    const ordinary = (await messages(bob, g)).find((x) => x.authorId === bob.userId);
    expect(ordinary.plain).toBeUndefined();
  });
});
