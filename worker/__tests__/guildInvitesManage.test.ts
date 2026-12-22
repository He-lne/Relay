import { beforeEach, describe, expect, it } from "vitest";
import { P } from "../../shared/permissions";
import { api, db } from "./helpers";
import { addToGuild, base, makeGuild, registerMember, reset, roleFor } from "./guild-mod-helpers";

beforeEach(reset);

async function setup() {
  const [owner, mod, bob, carol, stranger] = await Promise.all(
    ["owner", "moddy", "bobby", "carol", "stranger"].map(registerMember),
  );
  const g = await makeGuild(owner);
  for (const m of [mod, bob, carol]) await addToGuild(owner, m, g);
  await roleFor(owner, g, mod, "Inviters", P.view | P.send | P.invite | P.manageInvites);
  return { owner, mod, bob, carol, stranger, g };
}
const make = async (m: any, g: any, body: unknown = {}) =>
  (await api(m, "POST", `${base(g)}/invites`, body)).body.invite?.code as string;
const list = (m: any, g: any) => api(m, "GET", `${base(g)}/invites`);
const del = (m: any, g: any, code: string) => api(m, "DELETE", `${base(g)}/invites/${code}`);
const audit = async (m: any, g: any) => (await api(m, "GET", `${base(g)}/audit`)).body.entries as any[];
const count = async (g?: any) =>
  (await db
    .prepare("SELECT COUNT(*) AS n FROM guild_invites" + (g ? " WHERE guild_id = ?1" : ""))
    .bind(...(g ? [g.guildId] : []))
    .first<{ n: number }>())!.n;

describe("revoking", () => {
  it("creator, manageInvites holder and stranger matrix", async () => {
    const { owner, mod, bob, carol, stranger, g } = await setup();
    const mine = await make(bob, g);
    expect((await del(carol, g, mine)).status).toBe(403); // another member: no
    expect((await del(stranger, g, mine)).status).toBe(404); // not in the server
    expect(await count(g)).toBeGreaterThan(0);
    expect((await del(mod, g, mine)).status).toBe(200); // manageInvites
    const own = await make(carol, g);
    expect((await del(carol, g, own)).status).toBe(200); // creator
    const third = await make(bob, g);
    expect((await del(owner, g, third)).status).toBe(200); // owner holds every bit
    expect((await del(owner, g, third)).status).toBe(200); // idempotent
    const rows = (await audit(owner, g)).filter((e) => e.action === "invite.revoke");
    expect(rows).toHaveLength(3);
    expect(rows.find((e) => e.actor === carol.userId).meta.own).toBe(1);
    expect(rows.find((e) => e.actor === mod.userId).target).toBe(bob.userId);
  });

  it("a code of another server cannot be revoked through this one", async () => {
    const { owner, bob, g } = await setup();
    const other = await makeGuild(owner);
    const foreign = await make(owner, other);
    expect((await del(owner, g, foreign)).status).toBe(200); // looks idempotent, but nothing happened
    expect(await count(other)).toBe(1);
    void bob;
  });

  it("revoke-all needs manageInvites, clears only this server, and is audited with a count", async () => {
    const { owner, mod, bob, g } = await setup();
    const other = await makeGuild(owner);
    await make(owner, other);
    await make(bob, g);
    expect((await api(bob, "POST", `${base(g)}/invites/revoke-all`)).status).toBe(403);
    const res = await api(mod, "POST", `${base(g)}/invites/revoke-all`);
    expect(res.status).toBe(200);
    expect(res.body.revoked).toBeGreaterThan(0);
    expect(await count(g)).toBe(0);
    expect(await count(other)).toBe(1);
    expect((await audit(owner, g)).find((e) => e.action === "invite.revoke_all").meta.count).toBe(res.body.revoked);
  });
});

describe("list", () => {
  it("managers see everyone's invites with the creator name; others see only their own; never another server", async () => {
    const { owner, mod, bob, carol, g } = await setup();
    const other = await makeGuild(owner);
    const foreign = await make(owner, other);
    await make(bob, g);
    await make(carol, g);
    const asMod = (await list(mod, g)).body;
    expect(asMod.canManage).toBe(true);
    expect(asMod.invites.some((i: any) => i.creator === "bobby")).toBe(true);
    expect(asMod.invites.some((i: any) => i.code === foreign)).toBe(false);
    const asBob = (await list(bob, g)).body;
    expect(asBob.canManage).toBe(false);
    expect(asBob.invites.every((i: any) => i.createdBy === bob.userId)).toBe(true);
    expect(asBob.invites.length).toBe(1);
  });
});

describe("caps and pause", () => {
  it("one member holds at most 10 live invites", async () => {
    const { bob, g } = await setup();
    for (let i = 0; i < 10; i++) expect((await api(bob, "POST", `${base(g)}/invites`, {})).status).toBe(201);
    const over = await api(bob, "POST", `${base(g)}/invites`, {});
    expect(over.status).toBe(400);
    expect(over.body.error).toMatch(/10 open invites/);
  });

  it("pause blocks create, join and preview with the invalid-invite answer; resuming restores them", async () => {
    const { owner, mod, bob, stranger, g } = await setup();
    const code = await make(bob, g);
    expect((await api(bob, "PUT", `${base(g)}/invites/pause`, { paused: true })).status).toBe(403);
    expect((await api(mod, "PUT", `${base(g)}/invites/pause`, { paused: true })).status).toBe(200);
    expect((await list(mod, g)).body.paused).toBe(true);
    const create = await api(bob, "POST", `${base(g)}/invites`, {});
    expect(create.status).toBe(409);
    const preview = await api(stranger, "GET", `/api/guilds/invite/${code}`);
    const bad = await api(stranger, "GET", `/api/guilds/invite/zzzzzzzzzz`);
    expect(preview.status).toBe(404);
    expect(preview.body).toEqual(bad.body);
    const join = await api(stranger, "POST", `/api/guilds/invite/${code}/join`, { accept: true });
    expect(join.status).toBe(404);
    expect(join.body).toEqual(bad.body);
    expect((await api(mod, "PUT", `${base(g)}/invites/pause`, { paused: false })).status).toBe(200);
    expect((await api(stranger, "POST", `/api/guilds/invite/${code}/join`, { accept: true })).status).toBe(200);
    const acts = (await audit(owner, g)).filter((e) => e.action === "invites.pause").map((e) => e.meta.on);
    expect(acts).toEqual([0, 1]);
  });

  it("creating an invite is audited without the code", async () => {
    const { owner, bob, g } = await setup();
    const code = await make(bob, g, { maxUses: 3, expiresInHours: 2 });
    const row = (await audit(owner, g)).find((e) => e.action === "invite.create" && e.actor === bob.userId);
    expect(row.meta).toEqual({ max: 3, hours: 2 });
    expect(JSON.stringify(row)).not.toContain(code);
  });
});
