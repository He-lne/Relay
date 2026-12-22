import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_AUTOMOD, parseAutomod, type AutomodConfig } from "../../shared/automod";
import { P } from "../../shared/permissions";
import { api } from "./helpers";
import { addToGuild, base, inGuild, makeGuild, registerMember, reset, roleFor, sayWith } from "./guild-mod-helpers";

beforeEach(reset);

async function setup() {
  const [owner, mod, bob, carol] = await Promise.all(["owner", "moddy", "bobby", "carol"].map(registerMember));
  const g = await makeGuild(owner);
  for (const m of [mod, bob, carol]) await addToGuild(owner, m, g);
  await roleFor(owner, g, mod, "Mods", P.view | P.send | P.manageServer | P.manageMessages);
  return { owner, mod, bob, carol, g };
}
const cfg = (over: Partial<AutomodConfig> = {}): AutomodConfig => ({ ...DEFAULT_AUTOMOD, ...over });
const put = (m: any, g: any, body: unknown) => api(m, "PUT", `${base(g)}/automod`, body);
const audit = async (m: any, g: any) => (await api(m, "GET", `${base(g)}/audit`)).body.entries as any[];
/** The per-person burst limiter is not what these tests are about: refill it. */
const calm = (g: any) => inGuild(g, (i) => i.buckets.clear());
const rows = (g: any) => inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM messages").one().n as number);

describe("automod config", () => {
  it("needs manageServer, is validated and size-capped, and travels in the structure for every member", async () => {
    const { owner, bob, g } = await setup();
    const rules = cfg({ words: ["spam*", "bad"], links: { mode: "deny", hosts: ["evil.example"] } });
    expect((await put(bob, g, rules)).status).toBe(403);
    expect((await put(owner, g, rules)).status).toBe(200);
    const s = (await api(bob, "GET", `${base(g)}/structure`)).body.structure;
    expect(s.automod.words).toEqual(["spam*", "bad"]);
    expect(s.automod.links).toEqual({ mode: "deny", hosts: ["evil.example"] });
  });

  it("rejects unknown fields, out-of-range numbers, whitespace in words, 101 entries and oversize JSON", async () => {
    const { owner, g } = await setup();
    expect((await put(owner, g, { ...cfg(), extra: 1 })).status).toBe(400);
    expect((await put(owner, g, cfg({ rate: { on: true, max: 4, action: "reject", minutes: 5 } }))).status).toBe(400);
    expect((await put(owner, g, cfg({ mentions: { on: true, max: 21, action: "reject", minutes: 5 } }))).status).toBe(
      400,
    );
    expect((await put(owner, g, cfg({ words: ["two words"] }))).status).toBe(400);
    expect((await put(owner, g, cfg({ words: Array.from({ length: 101 }, (_, i) => "w" + i) }))).status).toBe(400);
    const sixty = Array.from({ length: 60 }, (_, i) => "w" + i);
    const fifty = Array.from({ length: 50 }, (_, i) => `h${i}.example`);
    expect((await put(owner, g, cfg({ words: sixty, links: { mode: "deny", hosts: fifty } }))).status).toBe(400); // 110
    // 100 long words are over 2 KB
    const long = Array.from({ length: 100 }, (_, i) => ("x".repeat(30) + i).slice(0, 32));
    expect((await put(owner, g, cfg({ words: long }))).status).toBe(400);
    expect(() => parseAutomod({ ...cfg(), exemptRoles: ["not-a-uuid"] })).toThrow();
  });

  it("writes an audit row with counts only (never the words)", async () => {
    const { owner, g } = await setup();
    await put(owner, g, cfg({ words: ["secretword"] }));
    const [row] = await audit(owner, g);
    expect(row).toMatchObject({ action: "automod.update", actor: owner.userId });
    expect(JSON.stringify(row)).not.toContain("secretword");
    expect(row.meta.words).toBe(1);
  });
});

describe("server-enforced rules (metadata only)", () => {
  it("the (N+1)th message inside 10 s is rejected with 429; moderators and exempt roles are not limited", async () => {
    const { owner, mod, bob, g } = await setup();
    await put(owner, g, cfg({ rate: { on: true, max: 5, action: "reject", minutes: 5 } }));
    for (let i = 0; i < 5; i++) expect((await sayWith(bob, g, "m" + i)).status).toBe(201);
    const over = await sayWith(bob, g, "too many");
    expect(over.status).toBe(429);
    expect(over.body.error).toMatch(/too fast/i);
    for (let i = 0; i < 8; i++) expect((await sayWith(mod, g, "mod" + i)).status).toBe(201);
    expect(await rows(g)).toBe(5 + 8);
  });

  it("the window slides: after 10 s the sender may send again", async () => {
    const { owner, bob, g } = await setup();
    await put(owner, g, cfg({ rate: { on: true, max: 5, action: "reject", minutes: 5 } }));
    for (let i = 0; i < 5; i++) await sayWith(bob, g, "m" + i);
    expect((await sayWith(bob, g, "x")).status).toBe(429);
    await inGuild(g, (i) => {
      for (const ts of i.automodState.rate.values()) for (let k = 0; k < ts.length; k++) ts[k] -= 11_000;
    });
    expect((await sayWith(bob, g, "later")).status).toBe(201);
  });

  it("a mention count over the cap is rejected (400), and exempt channels skip it", async () => {
    const { owner, bob, carol, g } = await setup();
    await put(owner, g, cfg({ mentions: { on: true, max: 3, action: "reject", minutes: 5 } }));
    const ids = [owner.userId, carol.userId];
    expect((await sayWith(bob, g, "hi", { mentions: { users: ids, roles: [], everyone: false } })).status).toBe(201);
    await roleFor(owner, g, bob, "Pingers", P.view | P.send | P.mentionAll);
    const roleId = await roleFor(owner, g, carol, "R", P.view);
    const four = { users: ids, roles: [roleId], everyone: false };
    expect((await sayWith(bob, g, "hi", { mentions: four })).status).toBe(201); // exactly 3
    const five = { users: ids, roles: [roleId], everyone: true };
    const rejected = await sayWith(bob, g, "hi", { mentions: five });
    expect([400, 403]).toContain(rejected.status);
    await put(
      owner,
      g,
      cfg({ mentions: { on: true, max: 3, action: "reject", minutes: 5 }, exemptChannels: [g.channelId] }),
    );
    expect((await sayWith(bob, g, "hi", { mentions: four })).status).toBe(201);
  });

  it("auto-timeout action times the sender out, writes one audit row by 'automod', and sends stop", async () => {
    const { owner, bob, g } = await setup();
    await put(owner, g, cfg({ rate: { on: true, max: 5, action: "timeout", minutes: 7 } }));
    for (let i = 0; i < 5; i++) await sayWith(bob, g, "m" + i);
    const res = await sayWith(bob, g, "flood");
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/timed you out/);
    const me = (await api(bob, "GET", `${base(g)}/structure`)).body.structure.me;
    expect(me.timeoutUntil).toBeGreaterThan(Date.now() + 6 * 60_000);
    const log = (await audit(owner, g)).filter((e) => e.action === "automod.timeout");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actor: "automod", target: bob.userId });
    expect((await sayWith(bob, g, "still")).status).toBe(403);
    expect((await audit(owner, g)).filter((e) => e.action === "automod.timeout")).toHaveLength(1);
  });

  it("holds counters in memory only: sending under the cap writes no extra rows", async () => {
    const { owner, bob, g } = await setup();
    await put(owner, g, cfg({ rate: { on: true, max: 20, action: "reject", minutes: 5 } }));
    const tables = () =>
      inGuild(g, (i) =>
        i.sql
          .exec("SELECT name, 0 AS n FROM sqlite_master WHERE type = 'table'")
          .toArray()
          .map((r: any) => r.name)
          .sort(),
      );
    const before = await tables();
    await sayWith(bob, g, "one");
    expect(await tables()).toEqual(before);
    const written = await inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM meta").one().n as number);
    await sayWith(bob, g, "two");
    expect(await inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM meta").one().n as number)).toBe(written);
  });
});

describe("automod reports from moderators' clients", () => {
  it("only moderators may file reason 'automod', once per message, at most 20 an hour", async () => {
    const { owner, mod, bob, carol, g } = await setup();
    const ids: number[] = [];
    for (let i = 0; i < 22; i++) {
      await calm(g);
      ids.push((await sayWith(i % 2 ? carol : bob, g, "m" + i, {})).body.message?.id);
    }
    const file = (u: any, id: number) =>
      api(u, "POST", `${base(g)}/channels/${g.channelId}/messages/${id}/report`, { reason: "automod" });
    expect((await file(carol, ids[0])).status).toBe(403);
    expect((await file(owner, ids[0])).status).toBe(201);
    expect((await file(mod, ids[0])).status).toBe(409);
    let last = 0;
    for (let i = 1; i < 22; i++) {
      await calm(g);
      last = (await file(i % 2 ? owner : mod, ids[i])).status; // two reporters: each is capped at 10 an hour
    }
    expect(last).toBe(429);
    const n = await inGuild(
      g,
      (i) => i.sql.exec("SELECT COUNT(*) AS n FROM reports WHERE reason = 'automod'").one().n as number,
    );
    expect(n).toBe(20);
  });
});

describe("server settings and slow mode audit", () => {
  it("manageServer sets defaultNotifyLevel and auditRetentionDays; others get 403; changes are audited", async () => {
    const { owner, bob, g } = await setup();
    const patch = (m: any, b: unknown) => api(m, "PATCH", `${base(g)}/settings`, b);
    expect((await patch(bob, { defaultNotifyLevel: "mentions" })).status).toBe(403);
    expect((await patch(owner, { defaultNotifyLevel: "loud" })).status).toBe(400);
    expect((await patch(owner, { auditRetentionDays: 10 })).status).toBe(400);
    const ok = await patch(owner, { defaultNotifyLevel: "mentions", auditRetentionDays: 180 });
    expect(ok.status).toBe(200);
    const s = (await api(bob, "GET", `${base(g)}/structure`)).body.structure;
    expect(s.settings).toEqual({ defaultNotifyLevel: "mentions", auditRetentionDays: 180 });
    expect(await inGuild(g, (i) => i.audit.retentionDays())).toBe(180);
    const keys = (await audit(owner, g))
      .filter((e) => e.action === "server.setting")
      .map((e) => e.meta.key)
      .sort();
    expect(keys).toEqual(["auditRetentionDays", "defaultNotifyLevel"]);
    await patch(owner, { defaultNotifyLevel: "mentions" }); // unchanged: no extra row
    expect((await audit(owner, g)).filter((e) => e.action === "server.setting")).toHaveLength(2);
  });

  it("a slow-mode change writes an audit row, an unchanged value does not", async () => {
    const { owner, g } = await setup();
    const slow = (n: number) => api(owner, "PATCH", `${base(g)}/channels/${g.channelId}`, { slowMode: n });
    await slow(15);
    await slow(15);
    await slow(0);
    const rows_ = (await audit(owner, g)).filter((e) => e.action === "channel.slowmode");
    expect(rows_.map((e) => e.meta.secs)).toEqual([0, 15]);
    expect(rows_[0].meta.ch).toBe(g.channelId);
  });
});
