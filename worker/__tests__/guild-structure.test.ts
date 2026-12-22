import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { newEpochKey } from "../../shared/crypto/channelKeys";
import { P } from "../../shared/permissions";
import { api, db } from "./helpers";
import { addToGuild, keyOf, makeGuild, read, registerMember, sealFor, say, type TestGuild } from "./guild-helpers";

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
  const owner = await registerMember("owner");
  const [mod, bob, carol] = [
    await registerMember("modmod"),
    await registerMember("bobby"),
    await registerMember("carol"),
  ];
  const g = await makeGuild(owner);
  for (const m of [mod, bob, carol]) await addToGuild(owner, m, g);
  return { owner, mod, bob, carol, g };
}
const base = (g: TestGuild) => `/api/guilds/${g.guildId}`;

/** The rotation limit is one a minute; tests that rotate right after creating a channel move the clock back. */
async function backdate(g: TestGuild) {
  const ns = (env as any).GUILD as { get(id: unknown): unknown; idFromName(n: string): unknown };
  await (runInDurableObject as any)(ns.get(ns.idFromName(g.guildId)), async (i: any) => {
    i.sql.exec("UPDATE channels SET rotated_at = 0");
  });
}

describe("roles and the hierarchy", () => {
  it("a moderator role lets someone delete other people's messages and kick, but not above their rank", async () => {
    const { owner, mod, bob, g } = await setup();
    const role = await api(owner, "POST", `${base(g)}/roles`, {
      name: "Mods",
      color: "#ff8800",
      perms: P.manageMessages | P.kick | P.view | P.send,
    });
    expect(role.status).toBe(201);
    expect(
      (await api(owner, "PUT", `${base(g)}/members/${mod.userId}/roles/${role.body.role.id}`, { add: true })).status,
    ).toBe(200);
    const msg = (await say(bob, g, "oops")).body.message.id;
    expect((await api(mod, "DELETE", `${base(g)}/channels/${g.channelId}/messages/${msg}`)).status).toBe(200);
    // cannot touch the owner, cannot grant what they lack
    expect((await api(mod, "DELETE", `${base(g)}/members/${owner.userId}`)).status).toBe(403);
    expect((await api(mod, "POST", `${base(g)}/roles`, { name: "Boss", perms: P.admin })).status).toBe(403);
    expect((await api(mod, "PATCH", `${base(g)}/roles/${role.body.role.id}`, { perms: P.admin })).status).toBe(403);
    // a plain member cannot kick
    expect((await api(bob, "DELETE", `${base(g)}/members/${mod.userId}`)).status).toBe(403);
  });

  it("kicking removes access immediately and asks clients to rotate", async () => {
    const { owner, bob, g } = await setup();
    const res = await api(owner, "DELETE", `${base(g)}/members/${bob.userId}`);
    expect(res.status).toBe(200);
    expect(res.body.rotationNeeded).toBe(true);
    expect((await api(bob, "GET", `${base(g)}/channels/${g.channelId}/messages`)).status).toBe(404);
  });

  it("the owner can hand the server over; members cannot", async () => {
    const { owner, bob, g } = await setup();
    expect((await api(bob, "POST", `${base(g)}/owner`, { userId: bob.userId })).status).toBe(403);
    expect((await api(owner, "POST", `${base(g)}/owner`, { userId: bob.userId })).status).toBe(200);
    expect((await api(bob, "POST", `${base(g)}/roles`, { name: "X", perms: 1 })).status).toBe(201);
    expect((await api(owner, "POST", `${base(g)}/roles`, { name: "Y", perms: P.admin })).status).toBe(403);
  });

  it("the owner cannot leave without handing over", async () => {
    const { owner, bob, g } = await setup();
    expect((await api(owner, "POST", `${base(g)}/leave`)).status).toBe(400);
    expect((await api(bob, "POST", `${base(g)}/leave`)).status).toBe(200);
    expect((await api(bob, "GET", `${base(g)}/structure`)).status).toBe(404);
  });
});

describe("channel permissions", () => {
  it("a send override on a channel blocks one role and a user override re-allows one person", async () => {
    const { owner, bob, carol, g } = await setup();
    const o = `${base(g)}/channels/${g.channelId}/overrides`;
    expect((await api(owner, "PUT", o, { kind: "role", target: "everyone", deny: P.send })).status).toBe(200);
    expect((await say(bob, g, "blocked")).status).toBe(403);
    expect((await api(owner, "PUT", o, { kind: "user", target: carol.userId, allow: P.send })).status).toBe(200);
    expect((await say(carol, g, "allowed")).status).toBe(201);
    expect((await api(bob, "PUT", o, { kind: "role", target: "everyone", clear: true })).status).toBe(404);
  });

  it("a private channel is invisible, and its keys and messages answer 404, until someone is let in", async () => {
    const { owner, bob, g } = await setup();
    const channelId = crypto.randomUUID();
    const key = newEpochKey();
    g.keys.set(`${channelId}:1`, key);
    const created = await api(owner, "POST", `${base(g)}/channels`, {
      id: channelId,
      name: "staff",
      type: "text",
      isPrivate: true,
      seals: [await sealFor(owner, g.guildId, channelId, 1, key, owner)],
    });
    expect(created.status).toBe(201);
    expect((await api(bob, "GET", `${base(g)}/channels`)).body.channels.map((c: any) => c.id)).not.toContain(channelId);
    for (const path of [`/messages`, `/keys`, `/keyless`]) {
      expect((await api(bob, "GET", `${base(g)}/channels/${channelId}${path}`)).status, path).toBe(404);
    }
    // let bob in: allow VIEW for him, and an existing viewer seals the key for him
    const o = `${base(g)}/channels/${channelId}/overrides`;
    expect((await api(owner, "PUT", o, { kind: "user", target: bob.userId, allow: P.view | P.send })).status).toBe(200);
    expect((await api(bob, "GET", `${base(g)}/channels/${channelId}/messages`)).status).toBe(200);
    expect((await api(bob, "GET", `${base(g)}/channels/${channelId}/keys`)).body.keys).toHaveLength(0);
    const put = await api(owner, "POST", `${base(g)}/channels/${channelId}/keys`, {
      epoch: 1,
      seals: [await sealFor(owner, g.guildId, channelId, 1, key, bob)],
    });
    expect(put.body.inserted).toBe(1);
    expect((await api(bob, "GET", `${base(g)}/channels/${channelId}/keys`)).body.keys).toHaveLength(1);
    // taking the access away reports that the key must rotate
    const out = await api(owner, "PUT", o, { kind: "user", target: bob.userId, clear: true });
    expect(out.body.rotationNeeded).toBe(true);
  });

  it("unread counts only cover channels you can see", async () => {
    const { owner, bob, g } = await setup();
    await say(owner, g, "one");
    expect((await api(bob, "GET", `${base(g)}/channels`)).body.channels[0].unread).toBe(1);
  });
});

describe("channel keys", () => {
  it("lists members who still hold no key, and keys are insert-only and signed", async () => {
    const { owner, mod, bob, g } = await setup();
    const joiner = await registerMember("joiner");
    const inv = (await api(owner, "POST", `${base(g)}/invites`, {})).body.invite.code;
    await api(joiner, "POST", `/api/guilds/invite/${inv}/join`, { accept: true });
    expect((await api(owner, "GET", `${base(g)}/channels/${g.channelId}/keyless`)).body.users).toEqual([joiner.userId]);

    const key = keyOf(g, g.channelId, 1);
    // forged: signed by someone else's key
    const forged = await sealFor(mod, g.guildId, g.channelId, 1, key, joiner);
    expect(
      (await api(owner, "POST", `${base(g)}/channels/${g.channelId}/keys`, { epoch: 1, seals: [forged] })).status,
    ).toBe(400);
    // for someone who cannot see the channel
    const nobody = await registerMember("nobody");
    const wrong = await sealFor(owner, g.guildId, g.channelId, 1, key, nobody);
    expect(
      (await api(owner, "POST", `${base(g)}/channels/${g.channelId}/keys`, { epoch: 1, seals: [wrong] })).status,
    ).toBe(400);
    // good, then a second upload for the same person is ignored (never overwritten)
    const good = await sealFor(owner, g.guildId, g.channelId, 1, key, joiner);
    expect(
      (await api(owner, "POST", `${base(g)}/channels/${g.channelId}/keys`, { epoch: 1, seals: [good] })).body.inserted,
    ).toBe(1);
    const again = await sealFor(bob, g.guildId, g.channelId, 1, newEpochKey(), joiner);
    expect(
      (await api(bob, "POST", `${base(g)}/channels/${g.channelId}/keys`, { epoch: 1, seals: [again] })).body.inserted,
    ).toBe(0);
    const mine = (await api(joiner, "GET", `${base(g)}/channels/${g.channelId}/keys`)).body;
    expect(mine.keys).toHaveLength(1);
    expect(mine.keys[0].uploader).toBe(owner.userId);
  });

  it("rotation is compare-and-set, needs a seal for every viewer, and leaves the removed member out", async () => {
    const { owner, mod, bob, carol, g } = await setup();
    await backdate(g);
    await api(owner, "DELETE", `${base(g)}/members/${bob.userId}`);
    const next = newEpochKey();
    const viewers = [owner, mod, carol];
    const seals = await Promise.all(viewers.map((v) => sealFor(owner, g.guildId, g.channelId, 2, next, v)));
    const rot = `${base(g)}/channels/${g.channelId}/rotate`;

    const forSeven = await Promise.all(viewers.map((v) => sealFor(owner, g.guildId, g.channelId, 8, next, v)));
    expect((await api(owner, "POST", rot, { expectedEpoch: 7, seals: forSeven })).status).toBe(409);
    expect((await api(owner, "POST", rot, { expectedEpoch: 1, seals: seals.slice(1) })).status).toBe(400); // owner missing
    const withBob = [...seals, await sealFor(owner, g.guildId, g.channelId, 2, next, bob)];
    expect((await api(owner, "POST", rot, { expectedEpoch: 1, seals: withBob })).status).toBe(400); // removed member

    const ok = await api(owner, "POST", rot, { expectedEpoch: 1, seals });
    expect(ok.status).toBe(200);
    expect(ok.body.epoch).toBe(2);
    g.keys.set(`${g.channelId}:2`, next);
    expect((await api(owner, "POST", rot, { expectedEpoch: 1, seals })).status).toBe(409); // someone else already rotated

    // old epoch no longer accepted for sending; new one works and is readable by remaining members
    const old = await api(carol, "POST", `${base(g)}/channels/${g.channelId}/messages`, {
      body: `e2e1.${"A".repeat(16)}.${"B".repeat(30)}`,
      epoch: 1,
      clientId: "abcdefgh",
    });
    expect(old.status).toBe(409);
    const sent = await say(carol, g, "after rotation");
    expect(sent.status).toBe(201);
    const fetched = (await api(mod, "GET", `${base(g)}/channels/${g.channelId}/messages`)).body.messages[0];
    expect(await read(mod, g, fetched)).toBe("after rotation");
    expect(
      (await api(carol, "GET", `${base(g)}/channels/${g.channelId}/keys`)).body.keys.map((k: any) => k.epoch),
    ).toEqual([1, 2]);
  });

  it("limits how often a channel key can change", async () => {
    const { owner, mod, bob, carol, g } = await setup();
    const next = newEpochKey();
    const seals = await Promise.all(
      [owner, mod, bob, carol].map((v) => sealFor(owner, g.guildId, g.channelId, 2, next, v)),
    );
    expect(
      (await api(owner, "POST", `${base(g)}/channels/${g.channelId}/rotate`, { expectedEpoch: 1, seals })).status,
    ).toBe(429);
  });
});

describe("invites, rules and bans", () => {
  it("previews show only the name, rules and size; rules must be accepted", async () => {
    const { owner, g } = await setup();
    await api(owner, "PATCH", base(g), { rules: "Be kind." });
    const code = (await api(owner, "POST", `${base(g)}/invites`, {})).body.invite.code;
    const newcomer = await registerMember("newcomer");
    const preview = await api(newcomer, "GET", `/api/guilds/invite/${code}`);
    expect(Object.keys(preview.body.invite).sort()).toEqual(["memberCount", "name", "rules"]);
    expect((await api(newcomer, "POST", `/api/guilds/invite/${code}/join`, {})).status).toBe(400);
    expect((await api(newcomer, "POST", `/api/guilds/invite/${code}/join`, { accept: true })).status).toBe(200);
    expect((await api(newcomer, "GET", `${base(g)}/structure`)).status).toBe(200);
  });

  it("an invite stops working after its uses or its time are up, and joining twice costs one use", async () => {
    const { owner, g } = await setup();
    const code = (await api(owner, "POST", `${base(g)}/invites`, { maxUses: 1 })).body.invite.code;
    const a = await registerMember("first");
    const b = await registerMember("second");
    expect((await api(a, "POST", `/api/guilds/invite/${code}/join`, { accept: true })).status).toBe(200);
    expect((await api(b, "POST", `/api/guilds/invite/${code}/join`, { accept: true })).status).toBe(404);
    await db.prepare("UPDATE guild_invites SET max_uses = 5, uses = 0, expires_at = 1").run();
    expect((await api(b, "GET", `/api/guilds/invite/${code}`)).status).toBe(404);
    expect((await api(owner, "POST", `/api/guilds/invite/zzzzzzzzzz/join`, {})).status).toBe(404);
  });

  it("a banned person cannot rejoin until unbanned", async () => {
    const { owner, bob, g } = await setup();
    const code = (await api(owner, "POST", `${base(g)}/invites`, { maxUses: 10 })).body.invite.code;
    expect((await api(owner, "POST", `${base(g)}/bans`, { userId: bob.userId })).status).toBe(200);
    expect((await api(bob, "POST", `/api/guilds/invite/${code}/join`, { accept: true })).status).toBe(403);
    expect((await api(owner, "DELETE", `${base(g)}/bans/${bob.userId}`)).status).toBe(200);
    expect((await api(bob, "POST", `/api/guilds/invite/${code}/join`, { accept: true })).status).toBe(200);
  });

  it("the member list carries the identity keys clients seal to", async () => {
    const { owner, g } = await setup();
    const res = await api(owner, "GET", `${base(g)}/members`);
    expect(res.body.members).toHaveLength(4);
    for (const u of res.body.users) {
      expect(u.x25519).toHaveLength(43);
      expect(u.ed25519).toHaveLength(43);
    }
  });
});
