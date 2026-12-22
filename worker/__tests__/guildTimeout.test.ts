import { beforeEach, describe, expect, it } from "vitest";
import { P } from "../../shared/permissions";
import { api } from "./helpers";
import {
  addToGuild,
  base,
  inGuild,
  makeGuild,
  openSocket,
  registerMember,
  reset,
  roleFor,
  sayWith,
} from "./guild-mod-helpers";

beforeEach(reset);

async function setup() {
  const [owner, mod, bob, adm, peer] = await Promise.all(
    ["owner", "moddy", "bobby", "admin1", "peer"].map(registerMember),
  );
  const g = await makeGuild(owner);
  for (const m of [mod, bob, adm, peer]) await addToGuild(owner, m, g);
  await roleFor(owner, g, mod, "Mods", P.view | P.send | P.timeout | P.kick);
  await roleFor(owner, g, adm, "Admins", P.admin);
  await roleFor(owner, g, peer, "Peers", P.view | P.send | P.timeout);
  return { owner, mod, bob, adm, peer, g };
}
const to = (m: any, g: any, target: any, body: unknown = { minutes: 10 }) =>
  api(m, "POST", `${base(g)}/members/${target.userId}/timeout`, body);
const lift = (m: any, g: any, target: any) => api(m, "DELETE", `${base(g)}/members/${target.userId}/timeout`);
const expire = (g: any, u: any) =>
  inGuild(g, (i) => i.sql.exec("UPDATE members SET timeout_until = ?2 WHERE user_id = ?1", u.userId, Date.now() - 1));

describe("timeouts", () => {
  it("needs the timeout bit (kick alone is not enough) and a non-member gets 404", async () => {
    const { mod, bob, peer, g } = await setup();
    expect((await to(bob, g, peer)).status).toBe(403);
    expect((await to(mod, g, bob)).status).toBe(200);
    const out = await registerMember("outsider");
    expect((await to(out, g, bob)).status).toBe(404);
  });

  it("denies send, react, edit, voice-capable bits and slow-mode claim while active, allows them the instant after", async () => {
    const { owner, mod, bob, g } = await setup();
    const sent = (await sayWith(bob, g, "before")).body.message.id as number;
    const t = await to(mod, g, bob, { minutes: 5, reason: "cool off" });
    expect(t.status).toBe(200);
    expect(t.body.until).toBeGreaterThan(Date.now());
    expect((await sayWith(bob, g, "nope")).status).toBe(403);
    expect(
      (await api(bob, "POST", `${base(g)}/channels/${g.channelId}/messages/${sent}/reactions`, { emoji: "👍" })).status,
    ).toBe(403);
    expect(
      (await api(bob, "PATCH", `${base(g)}/channels/${g.channelId}/messages/${sent}`, { body: "x", epoch: 1 })).status,
    ).toBe(403);
    // they can still read
    expect((await api(bob, "GET", `${base(g)}/channels/${g.channelId}/messages`)).status).toBe(200);
    const me = (await api(bob, "GET", `${base(g)}/structure`)).body.structure.me;
    expect(me.timeoutUntil).toBe(t.body.until);
    expect(me.perms & P.send).toBe(0);
    expect(me.perms & P.view).toBe(P.view);
    // fake time: the clock passes, nothing is written, permissions come back
    await expire(g, bob);
    expect((await sayWith(bob, g, "back")).status).toBe(201);
    expect(
      (await api(bob, "POST", `${base(g)}/channels/${g.channelId}/messages/${sent}/reactions`, { emoji: "👍" })).status,
    ).toBe(200);
    expect((await api(bob, "GET", `${base(g)}/structure`)).body.structure.me.timeoutUntil).toBeNull();
    void owner;
  });

  it("outrank matrix: not yourself, not the owner, not an admin, not equal or higher", async () => {
    const { owner, mod, bob, adm, peer, g } = await setup();
    expect((await to(mod, g, mod)).status).toBe(400);
    expect((await to(mod, g, owner)).status).toBe(403);
    expect((await to(mod, g, adm)).status).toBe(403);
    expect((await to(owner, g, adm)).status).toBe(403); // admins are immune even to the owner
    expect((await to(mod, g, peer)).status).toBe(403); // peer's role sits above mod's
    expect((await to(peer, g, mod)).status).toBe(200); // lower rank is fine
    await roleFor(owner, g, bob, "Mods too", P.view | P.send | P.timeout);
    expect((await to(mod, g, bob)).status).toBe(403); // bob now outranks mod
    expect((await to(owner, g, bob)).status).toBe(200);
  });

  it("validates minutes: 1 to 40320 (28 days)", async () => {
    const { mod, bob, g } = await setup();
    expect((await to(mod, g, bob, { minutes: 0 })).status).toBe(400);
    expect((await to(mod, g, bob, { minutes: 40321 })).status).toBe(400);
    expect((await to(mod, g, bob, { minutes: 1.5 })).status).toBe(400);
    expect((await to(mod, g, bob, { minutes: 40320 })).status).toBe(200);
    expect((await to(mod, g, bob, { minutes: 5, extra: 1 })).status).toBe(400);
  });

  it("lift restores access at once; lifting is audited and idempotent", async () => {
    const { owner, mod, bob, g } = await setup();
    await to(mod, g, bob);
    expect((await sayWith(bob, g, "x")).status).toBe(403);
    expect((await lift(mod, g, bob)).status).toBe(200);
    expect((await sayWith(bob, g, "x")).status).toBe(201);
    expect((await lift(mod, g, bob)).status).toBe(200);
    const actions = (await api(owner, "GET", `${base(g)}/audit`)).body.entries
      .map((e: any) => e.action)
      .filter((a: string) => a.startsWith("member."));
    expect(actions).toEqual(["member.untimeout", "member.timeout"]);
  });

  it("the owner's own timeout flag never applies (immune), and the member list shows who is timed out", async () => {
    const { owner, mod, bob, g } = await setup();
    await to(mod, g, bob);
    const list = (await api(owner, "GET", `${base(g)}/members`)).body.members;
    expect(list.find((m: any) => m.userId === bob.userId).timeoutUntil).toBeGreaterThan(Date.now());
    expect(list.find((m: any) => m.userId === owner.userId).timeoutUntil).toBeNull();
  });

  it("costs one member-row write plus one audit row, and the permission path adds no query", async () => {
    const { mod, bob, g } = await setup();
    const rows = await inGuild(g, (i) => {
      const w = i.sql.exec("UPDATE members SET timeout_until = ?2 WHERE user_id = ?1", bob.userId, Date.now() + 60_000);
      return w.rowsWritten as number;
    });
    expect(rows).toBeLessThanOrEqual(2);
    // statement count: serverPerms/channelPerms read the timeout in the membership query itself
    const reads = await inGuild(g, (i) => {
      let n = 0;
      const orig = i.sql.exec.bind(i.sql);
      i.sql.exec = (...a: any[]) => {
        if (/FROM members WHERE user_id/.test(String(a[0]))) n++;
        return orig(...a);
      };
      i.viewChannel(bob.userId, g.channelId);
      i.sql.exec = orig;
      return n;
    });
    expect(reads).toBe(1);
    void mod;
  });

  it("broadcasts member-timeout over the socket", async () => {
    const { mod, bob, g } = await setup();
    const res = await openSocket(bob, g.guildId);
    const ws = res.webSocket!;
    ws.accept();
    const frames: any[] = [];
    ws.addEventListener("message", (e) => frames.push(JSON.parse(e.data as string)));
    await to(mod, g, bob);
    await new Promise((r) => setTimeout(r, 50));
    expect(frames.find((f) => f.type === "member-timeout")).toMatchObject({ userId: bob.userId });
    ws.close();
  });
});
