import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { AUDIT_CRITICAL, AUDIT_LIMITS, BAN_PAGE, MOD_LIMITS } from "../../shared/moderation";
import { P } from "../../shared/permissions";
import { api } from "./helpers";
import { sealFor, keyOf } from "./guild-helpers";
import { backdate, makeChannel, sayWith } from "./guild-mod-helpers";
import {
  addToGuild,
  allowPlain,
  base,
  botCall,
  callHook,
  connectBot,
  connectMember,
  db,
  inGuild,
  makeBot,
  makeHook,
  reset,
  roleFor,
  setup,
  settle,
  todayKey,
  waitFor,
} from "./bots-helpers";
import { newEpochKey } from "../../shared/crypto/channelKeys";

/** Phase 8 review fixes: durable caps, timeouts, revocation, key checks, audit and the smaller leaks. */
beforeEach(async () => {
  await reset();
  await db.prepare("DELETE FROM site_settings WHERE key = 'bots'").run();
});

const ROLL = [{ name: "roll", description: "Roll", options: [] }];
const audit = async (m: any, g: any, q = "") => (await api(m, "GET", `${base(g)}/audit${q}`)).body.entries as any[];
const timeout = (by: any, g: any, who: any, minutes = 10) =>
  api(by, "POST", `${base(g)}/members/${who.userId}/timeout`, { minutes });

describe("daily caps survive the object sleeping", () => {
  it("the first post after every wake is persisted, so paced posts still count", async () => {
    const { boss, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    for (let n = 1; n <= 3; n++) {
      expect((await callHook(h.path, { content: "p" + n })).status).toBe(201);
      // the object is evicted between posts: all in-memory counters are gone
      await inGuild(g, (i) => i.botState.counters.clear());
    }
    const stored = await inGuild(g, (i) => i.sql.exec("SELECT v FROM meta WHERE k = ?1", `cnt:wh:${h.id}`).one().v);
    expect(stored).toBe(`${todayKey()}:3`);
    const guild = await inGuild(g, (i) => i.sql.exec("SELECT v FROM meta WHERE k = 'cnt:guild-plain'").one().v);
    expect(guild).toBe(`${todayKey()}:3`);
  });

  it("a plain post reaches the D1 usage meter without waiting for 25 posts", async () => {
    const { boss, g } = await setup();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    await callHook(h.path, { content: "one" });
    let n = 0;
    for (let t = 0; t < 40 && n !== 1; t++) {
      n = (await db.prepare("SELECT plain_posts AS n FROM usage_daily").first<{ n: number }>())?.n ?? 0;
      if (n !== 1) await settle(25);
    }
    expect(n).toBe(1);
  });

  it("the Worker remembers plain_off and rate_day per token, so repeats never reach the Guild", async () => {
    const { boss, g } = await setup();
    const h = await makeHook(boss, g);
    expect((await callHook(h.path, { content: "x" })).status).toBe(409);
    // flip the flag behind the Worker's back: the cached refusal still answers (no Durable Object request)
    await inGuild(g, (i) => i.sql.exec("UPDATE channels SET allow_plain = 1"));
    expect((await callHook(h.path, { content: "x" })).status).toBe(409);
    // turning it on through the API clears the remembered answer at once
    await allowPlain(boss, g);
    expect((await callHook(h.path, { content: "x" })).status).toBe(201);
    // a token over its daily cap is answered from memory until midnight
    await inGuild(g, (i) =>
      i.botState.counters.set(`wh:${h.id}`, { day: todayKey(), n: 500, saved: 500, wrote: true }),
    );
    const over = await callHook(h.path, { content: "x" });
    expect(over.status).toBe(429);
    await inGuild(g, (i) => i.botState.counters.clear());
    await inGuild(g, (i) => i.sql.exec("DELETE FROM meta WHERE k LIKE 'cnt:%'"));
    const again = await callHook(h.path, { content: "x" });
    expect(again.status).toBe(429);
    expect(Number(again.headers.get("Retry-After"))).toBeGreaterThan(60 - 1);
  });
});

describe("registering commands is bounded", () => {
  it("an identical list is a no-op (no write, no broadcast); a changed one is limited to one a minute", async () => {
    const { boss, bob, g } = await setup();
    const b = await makeBot(boss, g);
    const put = (cmds: unknown[]) => botCall(b.token, "PUT", "/api/bots/commands", { commands: cmds });
    expect((await put(ROLL)).body.count).toBe(1);
    const me = await connectMember(bob, g);
    const stamp = () => inGuild(g, (i) => i.sql.exec("SELECT v FROM meta WHERE k = ?1", `cmdput:${b.id}`).one().v);
    const first = await stamp();
    expect((await put(ROLL)).body.count).toBe(1);
    expect(await stamp()).toBe(first);
    await settle(80);
    expect(me.frames.filter((f) => f.type === "structure")).toEqual([]);
    const changed = await put([{ name: "roll", description: "Roll again", options: [] }]);
    expect(changed.status).toBe(429);
    expect(Number(changed.headers.get("Retry-After"))).toBe(60);
    await inGuild(g, (i) => i.sql.exec("DELETE FROM meta WHERE k LIKE 'cmdput:%'"));
    expect((await put([{ name: "roll", description: "Roll again", options: [] }])).status).toBe(200);
    expect(await waitFor(() => me.frames.filter((f) => f.type === "structure").length === 1)).toBe(true);
  });
});

describe("a timed-out member holds no power at all", () => {
  async function arrange() {
    const s = await setup();
    const { owner, boss, bob, carol, g } = s;
    // a role that sits below bob's own, to hand out (the owner's roles stack upward, so it is made first)
    const low = (await api(owner, "POST", `${base(g)}/roles`, { name: "Low", perms: P.view | P.send })).body.role.id;
    await roleFor(
      owner,
      g,
      bob,
      "Mods",
      P.view | P.send | P.kick | P.ban | P.timeout | P.manageMessages | P.manageRoles,
    );
    void boss;
    void carol;
    return { ...s, low };
  }

  it("strips moderator powers (kick, ban, pins, roles), not just the write bits; view stays", async () => {
    const { owner, bob, carol, g, low } = await arrange();
    // make sure the role order lets bob (Mods) act on carol before the timeout
    expect((await api(bob, "PUT", `${base(g)}/members/${carol.userId}/roles/${low}`, { add: true })).status).toBe(200);
    expect((await timeout(owner, g, bob)).status).toBe(200);
    const me = (await api(bob, "GET", `${base(g)}/structure`)).body.structure.me;
    expect(me.perms).toBe(P.view);
    expect((await api(bob, "PUT", `${base(g)}/members/${carol.userId}/roles/${low}`, { add: false })).status).toBe(403);
    expect((await api(bob, "POST", `${base(g)}/roles`, { name: "More", perms: P.view })).status).toBe(403);
    expect((await api(bob, "DELETE", `${base(g)}/members/${carol.userId}`)).status).toBe(403);
    expect((await api(bob, "POST", `${base(g)}/bans`, { userId: carol.userId })).status).toBe(403);
    expect((await api(bob, "GET", `${base(g)}/channels/${g.channelId}/messages`)).status).toBe(200);
  });

  it("pauses the webhooks and bots they created until the timeout ends", async () => {
    const { owner, boss, g } = await arrange();
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    const b = await makeBot(boss, g, "Dicey", ["post"]);
    expect((await callHook(h.path, { content: "ok" })).status).toBe(201);
    expect((await timeout(owner, g, boss)).status).toBe(200);
    const blocked = await callHook(h.path, { content: "no" });
    expect(blocked.status).toBe(403);
    expect(
      (await botCall(b.token, "POST", "/api/bots/messages", { channelId: g.channelId, content: "no" })).status,
    ).toBe(403);
    await inGuild(g, (i) => i.sql.exec("UPDATE members SET timeout_until = NULL WHERE user_id = ?1", boss.userId));
    expect((await callHook(h.path, { content: "back" })).status).toBe(201);
    expect(
      (await botCall(b.token, "POST", "/api/bots/messages", { channelId: g.channelId, content: "yes" })).status,
    ).toBe(201);
  });
});

describe("leaving, kicks and bans revoke webhooks and bots", () => {
  it("a kick deletes the member's webhooks and bots, closes the bot socket and audits it", async () => {
    const { owner, boss, g } = await setup();
    await roleFor(owner, g, boss, "Kickable", P.view | P.send | P.manageWebhooks);
    await allowPlain(owner, g);
    const h = await makeHook(boss, g);
    const b = await makeBot(boss, g);
    const gw = await connectBot(b.token);
    expect(gw.status).toBe(101);
    expect((await api(owner, "DELETE", `${base(g)}/members/${boss.userId}`, { reason: "rogue" })).status).toBe(200);
    expect(await waitFor(() => gw.closed() !== null)).toBe(true);
    expect((await callHook(h.path, { content: "x" })).status).toBe(401);
    expect(
      (await botCall(b.token, "POST", "/api/bots/messages", { channelId: g.channelId, content: "x" })).status,
    ).toBe(401);
    const row = (await audit(owner, g)).find((e) => e.action === "integrations.revoke");
    expect(row).toMatchObject({ actor: owner.userId, target: boss.userId, meta: { webhooks: 1, bots: 1 } });
    expect(await inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM webhooks").one().n)).toBe(0);
    expect(await inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM bots").one().n)).toBe(0);
  });

  it("leaving and being banned revoke them too", async () => {
    const { owner, boss, bob, g } = await setup();
    await roleFor(owner, g, bob, "Hooks", P.view | P.send | P.manageWebhooks);
    await makeHook(bob, g);
    expect((await api(bob, "POST", `${base(g)}/leave`)).status).toBe(200);
    expect(await inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM webhooks").one().n)).toBe(0);
    await makeBot(boss, g);
    expect((await api(owner, "POST", `${base(g)}/bans`, { userId: boss.userId })).status).toBe(200);
    expect(await inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM bots").one().n)).toBe(0);
  });
});

describe("a timeout survives leaving and rejoining", () => {
  it("rejoining while timed out restores the rest of it; an expired one does not", async () => {
    const { owner, bob, g } = await setup();
    const t = await timeout(owner, g, bob, 30);
    expect((await api(bob, "POST", `${base(g)}/leave`)).status).toBe(200);
    await addToGuild(owner, bob, g);
    const me = (await api(bob, "GET", `${base(g)}/structure`)).body.structure.me;
    expect(me.timeoutUntil).toBe(t.body.until);
    expect((await sayWith(bob, g, "x")).status).toBe(403);
    // expired while away: nothing comes back
    await inGuild(g, (i) =>
      i.sql.exec("UPDATE members SET timeout_until = ?1 WHERE user_id = ?2", Date.now() + 5_000, bob.userId),
    );
    expect((await api(bob, "POST", `${base(g)}/leave`)).status).toBe(200);
    await inGuild(g, (i) =>
      i.sql.exec("UPDATE meta SET v = ?1 WHERE k = ?2", String(Date.now() - 1), `tmo:${bob.userId}`),
    );
    await addToGuild(owner, bob, g);
    expect((await api(bob, "GET", `${base(g)}/structure`)).body.structure.me.timeoutUntil).toBeNull();
    expect(await inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM meta WHERE k LIKE 'tmo:%'").one().n)).toBe(0);
  });
});

describe("key checks", () => {
  it("channel creation and rotation without a key check are refused (400)", async () => {
    const { owner, bob, g } = await setup();
    const id = crypto.randomUUID();
    const key = newEpochKey();
    g.keys.set(`${id}:1`, key);
    const seals = [await sealFor(owner, g.guildId, id, 1, key, owner)];
    const raw = (path: string, body: unknown) =>
      SELF.fetch(`https://relay.test${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://relay.test", Cookie: owner.cookie },
        body: JSON.stringify(body),
      });
    expect((await raw(`${base(g)}/channels`, { id, name: "x", type: "text", seals })).status).toBe(400);
    await backdate(g);
    const next = newEpochKey();
    const rotSeals = [owner, bob].map((m) => sealFor(owner, g.guildId, g.channelId, 2, next, m));
    const res = await raw(`${base(g)}/channels/${g.channelId}/rotate`, {
      expectedEpoch: 1,
      seals: await Promise.all(rotSeals),
    });
    expect(res.status).toBe(400);
  });

  it("after a kick, only a member who holds a seal for the old epoch (with a check on record) may rotate", async () => {
    const { owner, boss, bob, carol, g } = await setup();
    const d = await (await import("./guild-helpers")).registerMember("davey");
    expect((await api(owner, "DELETE", `${base(g)}/members/${carol.userId}`)).status).toBe(200);
    await backdate(g);
    // dave joins afterwards and is not sealed anything yet
    await addToGuild(owner, d, g, []);
    const viewers = [owner, boss, bob, d];
    const next = newEpochKey();
    const seals = await Promise.all(viewers.map((v) => sealFor(d, g.guildId, g.channelId, 2, next, v)));
    expect(
      (await api(d, "POST", `${base(g)}/channels/${g.channelId}/rotate`, { expectedEpoch: 1, seals })).status,
    ).toBe(403);
    const bobSeals = await Promise.all(viewers.map((v) => sealFor(bob, g.guildId, g.channelId, 2, next, v)));
    expect(
      (await api(bob, "POST", `${base(g)}/channels/${g.channelId}/rotate`, { expectedEpoch: 1, seals: bobSeals }))
        .status,
    ).toBe(200);
  });

  it("legacy epochs without a check stay readable and keep accepting seals; a pending rotation then needs a manager", async () => {
    const { owner, boss, bob, carol, g } = await setup();
    await inGuild(g, (i) => i.sql.exec("DELETE FROM key_checks"));
    const keys = (await api(bob, "GET", `${base(g)}/channels/${g.channelId}/keys`)).body.keys;
    expect(keys[0].keyCheck).toBeNull();
    expect(keys).toHaveLength(1);
    // putSeals is still open for a legacy epoch
    const seal = await sealFor(owner, g.guildId, g.channelId, 1, keyOf(g, g.channelId, 1), carol);
    expect(
      (await api(owner, "POST", `${base(g)}/channels/${g.channelId}/keys`, { epoch: 1, seals: [seal] })).status,
    ).toBe(200);
    await api(owner, "DELETE", `${base(g)}/members/${carol.userId}`);
    await backdate(g);
    const next = newEpochKey();
    const seals = await Promise.all([owner, boss, bob].map((v) => sealFor(bob, g.guildId, g.channelId, 2, next, v)));
    expect(
      (await api(bob, "POST", `${base(g)}/channels/${g.channelId}/rotate`, { expectedEpoch: 1, seals })).status,
    ).toBe(403);
    const ownerSeals = await Promise.all(
      [owner, boss, bob].map((v) => sealFor(owner, g.guildId, g.channelId, 2, next, v)),
    );
    expect(
      (await api(owner, "POST", `${base(g)}/channels/${g.channelId}/rotate`, { expectedEpoch: 1, seals: ownerSeals }))
        .status,
    ).toBe(200);
  });
});

describe("audit hardening", () => {
  it("repeating a ban of someone already banned writes no new audit row; a purge still does", async () => {
    const { owner, bob, g } = await setup();
    const ban = (body: unknown) => api(owner, "POST", `${base(g)}/bans`, body);
    expect((await ban({ userId: bob.userId })).status).toBe(200);
    expect((await ban({ userId: bob.userId })).status).toBe(200);
    expect((await ban({ userId: bob.userId })).status).toBe(200);
    expect((await audit(owner, g)).filter((e) => e.action === "member.ban")).toHaveLength(1);
  });

  it("kick, ban and timeout are limited per moderator per minute", async () => {
    const { owner, bob, g } = await setup();
    for (let n = 0; n < MOD_LIMITS.actionsPerWindow; n++) {
      expect((await api(owner, "POST", `${base(g)}/bans`, { userId: bob.userId })).status).toBe(200);
    }
    const res = await api(owner, "POST", `${base(g)}/bans`, { userId: bob.userId });
    expect(res.status).toBe(429);
  });

  it("pruning removes ordinary rows first and keeps bans, role and owner changes", async () => {
    const { owner, bob, g } = await setup();
    const left = await inGuild(g, (i) => {
      i.audit.record(owner.userId, "member.ban", bob.userId);
      i.audit.record(owner.userId, "role.assign", bob.userId, { role: "r", add: 1 });
      for (let k = 0; k < AUDIT_LIMITS.pruneAt + 5; k++) i.audit.record(owner.userId, "invite.revoke", null);
      const n = (a: string) => i.sql.exec("SELECT COUNT(*) AS n FROM audit WHERE action = ?1", a).one().n as number;
      return [n("member.ban"), n("role.assign"), i.sql.exec("SELECT COUNT(*) AS n FROM audit").one().n as number];
    });
    expect(left[0]).toBe(1);
    expect(left[1]).toBeGreaterThanOrEqual(2); // the setup's own role assignment plus ours
    expect(left[2]).toBeLessThan(AUDIT_LIMITS.pruneAt); // back near the cap, not left to grow
    expect(AUDIT_CRITICAL).toContain("member.ban");
  });

  it("only critical rows past the soft cap do not rescan on every insert", async () => {
    const { owner, g } = await setup();
    const n = await inGuild(g, (i) => {
      for (let k = 0; k < AUDIT_LIMITS.pruneAt + 20; k++) i.audit.record(owner.userId, "member.unban", null);
      return i.sql.exec("SELECT COUNT(*) AS n FROM audit WHERE action = 'member.unban'").one().n as number;
    });
    expect(n).toBe(AUDIT_LIMITS.pruneAt + 20); // none lost: they are all critical and under the hard cap
  });

  it("logs role create and assign, owner change, channel create and delete, pins, and others' nicknames", async () => {
    const { owner, boss, bob, g } = await setup();
    const role = (await api(owner, "POST", `${base(g)}/roles`, { name: "Crew", perms: P.view | P.send })).body.role.id;
    await api(owner, "PUT", `${base(g)}/members/${bob.userId}/roles/${role}`, { add: true });
    await api(owner, "PUT", `${base(g)}/members/${bob.userId}/roles/${role}`, { add: true }); // no change, no row
    const side = await makeChannel(owner, g, [boss, bob]);
    const id = (await sayWith(bob, g, "pin me")).body.message.id as number;
    await api(owner, "POST", `${base(g)}/channels/${g.channelId}/pins/${id}`);
    await api(owner, "DELETE", `${base(g)}/channels/${g.channelId}/pins/${id}`);
    await api(owner, "PATCH", `${base(g)}/members/${bob.userId}/nickname`, { nickname: "Bobby B" });
    await api(bob, "PATCH", `${base(g)}/members/${bob.userId}/nickname`, { nickname: "Bobby C" }); // own: not logged
    await api(owner, "DELETE", `${base(g)}/channels/${side}`);
    await api(owner, "POST", `${base(g)}/owner`, { userId: bob.userId });
    const rows = await audit(bob, g); // bob is the owner now
    const count = (a: string) => rows.filter((e) => e.action === a).length;
    // (the setup's own "Integrators" role and its assignment are in the log too)
    expect(count("role.create")).toBe(2);
    expect(count("role.assign")).toBe(2);
    expect(count("channel.create")).toBe(1);
    expect(count("channel.delete")).toBe(1);
    expect(count("message.pin")).toBe(1);
    expect(count("message.unpin")).toBe(1);
    expect(count("member.nickname")).toBe(1);
    expect(count("owner.set")).toBe(1);
    expect(rows.find((e) => e.action === "role.assign" && e.target === bob.userId)).toMatchObject({
      target: bob.userId,
      meta: { role, add: 1 },
    });
  });
});

describe("webhook managers only reach channels they can use", () => {
  it("create, rotate, delete and list need view and send on the channel", async () => {
    const { owner, boss, bob, g } = await setup();
    const priv = await makeChannel(owner, g, [boss], { isPrivate: true });
    await allowPlain(owner, g, true, priv);
    const secret = await makeHook(owner, g, "Secret", priv);
    const mine = await makeHook(boss, g, "Mine");
    expect((await api(boss, "POST", `${base(g)}/webhooks`, { channelId: priv, name: "x" })).status).toBe(404);
    expect((await api(boss, "POST", `${base(g)}/webhooks/${secret.id}/rotate`)).status).toBe(404);
    expect((await api(boss, "DELETE", `${base(g)}/webhooks/${secret.id}`)).status).toBe(404);
    const listed = (await api(boss, "GET", `${base(g)}/webhooks`)).body.webhooks.map((w: any) => w.id);
    expect(listed).toEqual([mine.id]);
    expect((await api(owner, "GET", `${base(g)}/webhooks`)).body.webhooks).toHaveLength(2);
    // send-only denied on a channel also blocks (view without send)
    await api(owner, "PUT", `${base(g)}/channels/${g.channelId}/overrides`, {
      kind: "user",
      target: boss.userId,
      allow: 0,
      deny: P.send,
    });
    expect((await api(boss, "POST", `${base(g)}/webhooks`, { channelId: g.channelId, name: "x" })).status).toBe(404);
    void bob;
  });
});

describe("request bodies are capped while they stream", () => {
  it("a chunked DELETE body over the cap is 413, not buffered", async () => {
    const { owner, bob, g } = await setup();
    const stream = new ReadableStream({
      start(c) {
        const piece = new TextEncoder().encode("x".repeat(1000));
        for (let n = 0; n < 20; n++) c.enqueue(piece);
        c.close();
      },
    });
    const res = await SELF.fetch(`https://relay.test${base(g)}/members/${bob.userId}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Origin: "https://relay.test", Cookie: owner.cookie },
      body: stream,
      // @ts-expect-error duplex is required for streaming bodies
      duplex: "half",
    });
    expect(res.status).toBe(413);
    // the member is still there
    expect((await api(owner, "GET", `${base(g)}/members`)).body.members.some((m: any) => m.userId === bob.userId)).toBe(
      true,
    );
  });
});

describe("smaller leaks", () => {
  it("kicking checks permission and rank before anything is touched", async () => {
    const { owner, bob, carol, g } = await setup();
    expect((await api(bob, "DELETE", `${base(g)}/members/${carol.userId}`)).status).toBe(403);
    const rows = await db
      .prepare("SELECT COUNT(*) AS n FROM guild_members WHERE guild_id = ?1")
      .bind(g.guildId)
      .first<{ n: number }>();
    expect(rows!.n).toBe(4);
    expect((await api(owner, "DELETE", `${base(g)}/members/${carol.userId}`)).status).toBe(200);
  });

  it("the ban list is paged with a cursor", async () => {
    const { owner, g } = await setup();
    const ids: string[] = [];
    await db
      .batch(
        Array.from({ length: BAN_PAGE + 5 }, (_, n) => {
          const id = crypto.randomUUID();
          ids.push(id);
          return db
            .prepare(
              "INSERT INTO users (id, username, display_name, password_hash, salt, created_at) VALUES (?1, ?2, ?2, 'x', 'y', 0)",
            )
            .bind(id, `ban${n}`);
        }),
      )
      .catch(() => undefined);
    // users has more required columns in this schema: copy a real row instead
    const any = await db.prepare("SELECT * FROM users LIMIT 1").first<Record<string, unknown>>();
    const cols = Object.keys(any!);
    const stmts = [];
    for (let n = 0; n < BAN_PAGE + 5; n++) {
      const id = crypto.randomUUID();
      const row = { ...any!, id, username: `bn${n}x`, display_name: `bn${n}x`, email: null } as Record<string, unknown>;
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO users (${cols.join(",")}) VALUES (${cols.map((_, k) => `?${k + 1}`).join(",")})`,
          )
          .bind(...cols.map((c) => (c in row ? row[c] : null))),
        db
          .prepare("INSERT INTO guild_bans (guild_id, user_id, banned_by, created_at) VALUES (?1, ?2, ?3, ?4)")
          .bind(g.guildId, id, owner.userId, 1_000 + n),
      );
    }
    await db.batch(stmts);
    const one = await api(owner, "GET", `${base(g)}/bans`);
    expect(one.body.bans).toHaveLength(BAN_PAGE);
    expect(one.body.next).toMatch(/^\d+:[0-9a-f-]{36}$/);
    const two = await api(owner, "GET", `${base(g)}/bans?before=${encodeURIComponent(one.body.next)}`);
    expect(two.body.bans.length).toBe(5);
    expect(two.body.next).toBeNull();
  });

  it("used-up invites do not count toward the server's invite cap", async () => {
    const { owner, g } = await setup();
    const now = Date.now();
    await db.batch(
      Array.from({ length: 50 }, (_, n) =>
        db
          .prepare(
            "INSERT INTO guild_invites (code, guild_id, created_by, created_at, expires_at, max_uses, uses) VALUES (?1, ?2, ?3, ?4, ?5, 1, 1)",
          )
          .bind(`USEDUP${String(n).padStart(4, "0")}`, g.guildId, owner.userId, now, now + 86_400_000),
      ),
    );
    expect((await api(owner, "POST", `${base(g)}/invites`, {})).status).toBe(201);
  });

  it("one reporter can have only a few open reports at once", async () => {
    const { owner, bob, carol, g } = await setup();
    const ids: number[] = [];
    for (let n = 0; n <= MOD_LIMITS.reportOpenPerReporter; n++)
      ids.push((await sayWith(bob, g, "m" + n)).body.message.id as number);
    await inGuild(g, (i) => i.buckets.clear());
    for (let n = 0; n < MOD_LIMITS.reportOpenPerReporter; n++) {
      await inGuild(g, (i) => i.buckets.clear());
      expect(
        (await api(carol, "POST", `${base(g)}/channels/${g.channelId}/messages/${ids[n]}/report`, { reason: "spam" }))
          .status,
      ).toBe(201);
    }
    await inGuild(g, (i) => i.buckets.clear());
    const over = await api(carol, "POST", `${base(g)}/channels/${g.channelId}/messages/${ids[ids.length - 1]}/report`, {
      reason: "spam",
    });
    expect(over.status).toBe(429);
    void owner;
    void env;
  });
});
