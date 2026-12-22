import { beforeEach, describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, AUDIT_LIMITS } from "../../shared/moderation";
import { P } from "../../shared/permissions";
import { AuditLog } from "../guild-audit";
import { api } from "./helpers";
import { addToGuild, base, inGuild, makeGuild, registerMember, reset, roleFor, say } from "./guild-mod-helpers";

beforeEach(reset);

async function setup() {
  const [owner, mod, bob, out] = await Promise.all(["owner", "moddy", "bobby", "outsider"].map(registerMember));
  const g = await makeGuild(owner);
  await addToGuild(owner, mod, g);
  await addToGuild(owner, bob, g);
  return { owner, mod, bob, out, g };
}
const audit = (m: any, g: any, qs = "") => api(m, "GET", `${base(g)}/audit${qs}`);

describe("permission bits", () => {
  it("viewAudit gates reading the log, exactly; outsiders get 404", async () => {
    const { owner, mod, bob, out, g } = await setup();
    await roleFor(owner, g, mod, "Auditors", P.view | P.viewAudit);
    await roleFor(owner, g, bob, "Kickers", P.view | P.kick | P.ban | P.manageMessages | P.timeout | P.manageServer);
    expect((await audit(mod, g)).status).toBe(200);
    expect((await audit(bob, g)).status).toBe(403);
    expect((await audit(owner, g)).status).toBe(200);
    expect((await audit(out, g)).status).toBe(404);
  });

  it("every Phase 8 bit can be granted through a role and shows in my permissions", async () => {
    const { owner, mod, g } = await setup();
    await roleFor(
      owner,
      g,
      mod,
      "All new",
      P.view | P.timeout | P.viewAudit | P.manageWebhooks | P.manageInvites | P.useCommands,
    );
    const me = (await api(mod, "GET", `${base(g)}/structure`)).body.structure.me.perms as number;
    for (const bit of [P.timeout, P.viewAudit, P.manageWebhooks, P.manageInvites, P.useCommands])
      expect(me & bit).toBe(bit);
  });

  it("new servers give @everyone useCommands only (existing roles unchanged)", async () => {
    const { bob, g } = await setup();
    const me = (await api(bob, "GET", `${base(g)}/structure`)).body.structure.me.perms as number;
    expect(me & P.useCommands).toBe(P.useCommands);
    for (const bit of [P.timeout, P.viewAudit, P.manageWebhooks, P.manageInvites]) expect(me & bit).toBe(0);
  });
});

describe("audit rows", () => {
  it("a kick writes one row with actor, target and reason, and nothing that looks like content", async () => {
    const { owner, bob, g } = await setup();
    await say(bob, g, "secret words");
    const r = await api(owner, "DELETE", `${base(g)}/members/${bob.userId}`, { reason: "spamming links" });
    expect(r.status).toBe(200);
    const page = (await audit(owner, g)).body;
    expect(page.entries).toHaveLength(1);
    const e = page.entries[0];
    expect(e).toMatchObject({
      actor: owner.userId,
      action: "member.kick",
      target: bob.userId,
      meta: { reason: "spamming links" },
    });
    expect(Object.keys(e).sort()).toEqual(["action", "actor", "at", "id", "meta", "target"]);
    expect(JSON.stringify(page)).not.toContain("secret words");
  });

  it("pages newest first, caps the page at 50, filters by actor and action", async () => {
    const { owner, mod, g } = await setup();
    await inGuild(g, (i) => {
      for (let n = 0; n < 60; n++)
        i.audit.record(n % 2 ? mod.userId : owner.userId, n % 3 ? "member.unban" : "member.kick", mod.userId);
    });
    const first = (await audit(owner, g, "?limit=500")).body;
    expect(first.entries).toHaveLength(AUDIT_LIMITS.page);
    expect(first.entries[0].id).toBeGreaterThan(first.entries[1].id);
    expect(first.next).toBe(first.entries[49].id);
    const second = (await audit(owner, g, `?before=${first.next}&limit=50`)).body;
    expect(second.entries).toHaveLength(10);
    expect(second.next).toBeNull();
    const byActor = (await audit(owner, g, `?actor=${mod.userId}&limit=50`)).body;
    expect(byActor.entries.every((e: any) => e.actor === mod.userId)).toBe(true);
    const byAction = (await audit(owner, g, "?action=member.kick&limit=50")).body;
    expect(byAction.entries.every((e: any) => e.action === "member.kick")).toBe(true);
    expect((await audit(owner, g, "?action=%27%20OR%201%3D1")).body.entries).toEqual([]);
  });

  it("prunes in a batch: nothing until the table passes 2200, then back to the 2000 cap", async () => {
    const { owner, g } = await setup();
    const sizes = await inGuild(g, (i) => {
      const n = () => i.sql.exec("SELECT COUNT(*) AS n FROM audit").one().n as number;
      for (let k = 0; k < AUDIT_LIMITS.pruneAt; k++) i.audit.record(owner.userId, "invite.revoke", null);
      const before = n();
      i.audit.record(owner.userId, "invite.revoke", null);
      return [before, n()];
    });
    expect(sizes).toEqual([2200, 2000]);
  });

  it("retention days (default 90) drop old rows in the same prune batch", async () => {
    const { owner, g } = await setup();
    const left = await inGuild(g, (i) => {
      for (let k = 0; k < 10; k++) i.audit.record(owner.userId, "member.unban", null);
      i.sql.exec("UPDATE audit SET at = ?1", Date.now() - 100 * 86_400_000);
      for (let k = 0; k < AUDIT_LIMITS.pruneAt - 9; k++) i.audit.record(owner.userId, "member.unban", null);
      return i.sql.exec("SELECT COUNT(*) AS n FROM audit WHERE at < ?1", Date.now() - 90 * 86_400_000).one()
        .n as number;
    });
    expect(left).toBe(0);
  });
});

describe("meta shape", () => {
  it("rejects unknown keys, non-scalar values and unknown actions", () => {
    expect(() => AuditLog.meta("member.kick", { body: "hello" })).toThrow(/not allowed/);
    expect(() => AuditLog.meta("member.unban", { reason: "x" })).toThrow(/not allowed/);
    expect(() => AuditLog.meta("member.kick", { reason: { a: 1 } as any })).toThrow();
    expect(() => AuditLog.meta("nope" as any)).toThrow();
  });
  it("never exceeds 200 bytes: an over-long reason is shortened, other oversize is refused", () => {
    const long = '"'.repeat(150);
    const text = AuditLog.meta("message.delete", { ch: crypto.randomUUID(), mid: 9_999_999_999, reason: long });
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(AUDIT_LIMITS.metaBytes);
    expect(() => AuditLog.meta("override.set", { ch: "x".repeat(300) })).toThrow(/200 bytes/);
  });
  it("every action has a key list", () => {
    for (const a of AUDIT_ACTIONS) expect(() => AuditLog.meta(a)).not.toThrow();
  });
});
