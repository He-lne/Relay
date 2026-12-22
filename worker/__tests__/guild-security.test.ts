import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { P } from "../../shared/permissions";
import { api, db } from "./helpers";
import { addToGuild, makeGuild, registerMember, say, type TestGuild } from "./guild-helpers";

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM usage_daily"),
    db.prepare("DELETE FROM guild_invites"),
    db.prepare("DELETE FROM guild_members"),
    db.prepare("DELETE FROM guilds"),
    db.prepare("DELETE FROM users"),
  ]);
});

const base = (g: TestGuild) => `/api/guilds/${g.guildId}`;
const guildDo = (g: TestGuild) => {
  const ns = (env as any).GUILD as { get(id: unknown): unknown; idFromName(n: string): unknown };
  return ns.get(ns.idFromName(g.guildId));
};

async function roleFor(owner: any, g: TestGuild, member: any, name: string, perms: number) {
  const r = await api(owner, "POST", `${base(g)}/roles`, { name, perms });
  expect(r.status).toBe(201);
  await api(owner, "PUT", `${base(g)}/members/${member.userId}/roles/${r.body.role.id}`, { add: true });
  return r.body.role.id as string;
}

describe("channel overrides respect rank and what you hold", () => {
  it("a channel manager cannot grant permissions they lack or touch higher roles", async () => {
    const owner = await registerMember("owner");
    const [chan, bob, boss] = [
      await registerMember("chanmgr"),
      await registerMember("bobby"),
      await registerMember("bossy"),
    ];
    const g = await makeGuild(owner);
    for (const m of [chan, bob, boss]) await addToGuild(owner, m, g);
    await roleFor(owner, g, chan, "Channels", P.manageChannels | P.view | P.send);
    const bossRole = await roleFor(owner, g, boss, "Boss", P.view | P.send | P.manageMessages);
    const o = `${base(g)}/channels/${g.channelId}/overrides`;
    // cannot hand out manageMessages (not held), to themselves or anyone
    expect((await api(chan, "PUT", o, { kind: "user", target: chan.userId, allow: P.manageMessages })).status).toBe(
      403,
    );
    expect((await api(chan, "PUT", o, { kind: "role", target: "everyone", allow: P.manageMessages })).status).toBe(403);
    // cannot change overrides of a role above theirs, or of a person who outranks them
    expect((await api(chan, "PUT", o, { kind: "role", target: bossRole, deny: P.send })).status).toBe(403);
    expect((await api(chan, "PUT", o, { kind: "user", target: boss.userId, deny: P.send })).status).toBe(403);
    expect((await api(chan, "PUT", o, { kind: "user", target: owner.userId, deny: P.send })).status).toBe(403);
    // still allowed: what they hold, on people below them
    expect((await api(chan, "PUT", o, { kind: "user", target: bob.userId, deny: P.send })).status).toBe(200);
    expect((await say(bob, g, "muted")).status).toBe(403);
  });
});

describe("removed members", () => {
  it("the guild itself refuses a socket for someone who is not a member (stale Worker cache)", async () => {
    const owner = await registerMember("owner");
    const g = await makeGuild(owner);
    const res = await (runInDurableObject as any)(guildDo(g), (i: any) =>
      i.fetch(new Request("https://x/ws", { headers: { Upgrade: "websocket", "X-User-Id": crypto.randomUUID() } })),
    );
    expect(res.status).toBe(404);
  });

  it("a kicked member's old key seals are deleted, so rejoining gives no keys until re-sealed", async () => {
    const owner = await registerMember("owner");
    const bob = await registerMember("bobby");
    const g = await makeGuild(owner);
    await addToGuild(owner, bob, g);
    expect((await api(bob, "GET", `${base(g)}/channels/${g.channelId}/keys`)).body.keys).toHaveLength(1);
    expect((await api(owner, "DELETE", `${base(g)}/members/${bob.userId}`)).status).toBe(200);
    const code = (await api(owner, "POST", `${base(g)}/invites`, {})).body.invite.code;
    expect((await api(bob, "POST", `/api/guilds/invite/${code}/join`, { accept: true })).status).toBe(200);
    expect((await api(bob, "GET", `${base(g)}/channels/${g.channelId}/keys`)).body.keys).toHaveLength(0);
  });
});

describe("invite abuse", () => {
  it("a server holds a limited number of live invites", async () => {
    const owner = await registerMember("owner");
    const people = await Promise.all(["alice1", "bobby2", "carol3", "dave4", "erin5"].map(registerMember));
    const g = await makeGuild(owner);
    for (const m of people) await addToGuild(owner, m, g);
    await db.batch([db.prepare("DELETE FROM guild_invites"), db.prepare("DELETE FROM rate_limits")]);
    let made = 0;
    let capped = 0;
    // Each member may hold 10 live invites, the server 50: six people try 10 each.
    for (const who of [owner, ...people]) {
      for (let i = 0; i < 10; i++) {
        const status = (await api(who, "POST", `${base(g)}/invites`, {})).status;
        if (status === 201) made++;
        if (status === 400) capped++;
      }
    }
    expect(made).toBe(50);
    expect(capped).toBe(10);
  });
});
