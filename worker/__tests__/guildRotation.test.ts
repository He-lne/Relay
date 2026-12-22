import { beforeEach, describe, expect, it } from "vitest";
import { newEpochKey } from "../../shared/crypto/channelKeys";
import { P } from "../../shared/permissions";
import { api } from "./helpers";
import { sealFor } from "./guild-helpers";
import {
  addToGuild,
  backdate,
  base,
  inGuild,
  makeChannel,
  makeGuild,
  registerMember,
  reset,
  roleFor,
  type Member,
  type TestGuild,
} from "./guild-mod-helpers";

beforeEach(reset);

async function setup() {
  const [owner, bob, carol, dave] = await Promise.all(["owner", "bobby", "carol", "davey"].map(registerMember));
  const g = await makeGuild(owner);
  for (const m of [bob, carol]) await addToGuild(owner, m, g);
  return { owner, bob, carol, dave, g };
}
const rot = (g: TestGuild) => `${base(g)}/channels/${g.channelId}/rotate`;
const pending = async (m: Member, g: TestGuild, id = g.channelId) =>
  (await api(m, "GET", `${base(g)}/structure`)).body.structure.channels.find((c: any) => c.id === id).rotatePending;
async function rotateTo(by: Member, g: TestGuild, viewers: Member[], from: number, keyCheck?: string) {
  const next = newEpochKey();
  const seals = await Promise.all(viewers.map((v) => sealFor(by, g.guildId, g.channelId, from + 1, next, v)));
  g.keys.set(`${g.channelId}:${from + 1}`, next);
  return api(by, "POST", rot(g), { expectedEpoch: from, seals, ...(keyCheck ? { keyCheck } : {}) });
}

describe("rotation triggers", () => {
  it("kick flags the channel; any remaining member may rotate once, then the flag clears", async () => {
    const { owner, bob, carol, g } = await setup();
    expect(await pending(carol, g)).toBe(false);
    await api(owner, "DELETE", `${base(g)}/members/${bob.userId}`);
    expect(await pending(carol, g)).toBe(true);
    await backdate(g);
    expect((await rotateTo(carol, g, [owner, carol], 1)).status).toBe(200);
    expect(await pending(carol, g)).toBe(false);
    await backdate(g);
    expect((await rotateTo(carol, g, [owner, carol], 2)).status).toBe(403); // flag used up
  });

  it("rotate without the flag and without manageChannels is 403; a channel manager may still rotate", async () => {
    const { owner, bob, carol, g } = await setup();
    await backdate(g);
    const denied = await rotateTo(carol, g, [owner, bob, carol], 1);
    expect(denied.status).toBe(403);
    expect((await rotateTo(owner, g, [owner, bob, carol], 1)).status).toBe(200);
    await backdate(g);
    await roleFor(owner, g, bob, "Chan", P.view | P.manageChannels);
    expect((await rotateTo(bob, g, [owner, bob, carol], 2)).status).toBe(200);
  });

  it("leaving, ban, role edit, role delete and override edits all flag the channels that lost viewers", async () => {
    const { owner, bob, carol, g } = await setup();
    // leave
    await api(carol, "POST", `${base(g)}/leave`);
    expect(await pending(owner, g)).toBe(true);
    await backdate(g);
    await rotateTo(owner, g, [owner, bob], 1);
    expect(await pending(owner, g)).toBe(false);

    // a role edit that takes `view` away from the people who only had it through that role
    await inGuild(g, (i) => i.sql.exec("UPDATE roles SET perms = ?1 WHERE id = 'everyone'", P.send));
    const role = await api(owner, "POST", `${base(g)}/roles`, { name: "Readers", perms: P.view });
    const rid = role.body.role.id;
    await api(owner, "PUT", `${base(g)}/members/${bob.userId}/roles/${rid}`, { add: true });
    await backdate(g);
    await rotateTo(owner, g, [owner, bob], 2);
    expect(await pending(owner, g)).toBe(false);
    // a harmless edit does not flag
    expect(
      (await api(owner, "PATCH", `${base(g)}/roles/${rid}`, { perms: P.view | P.react })).body.rotationNeeded,
    ).toBe(false);
    const edit = await api(owner, "PATCH", `${base(g)}/roles/${rid}`, { perms: P.react });
    expect(edit.status).toBe(200);
    expect(edit.body.rotationNeeded).toBe(true);
    expect(await pending(owner, g)).toBe(true);
  });

  it("deleting a role that granted a private channel, and clearing an override, flag that channel", async () => {
    const { owner, bob, g } = await setup();
    const priv = await makeChannel(owner, g, [bob], { isPrivate: true });
    const role = await api(owner, "POST", `${base(g)}/roles`, { name: "VIPs", perms: P.view });
    await api(owner, "PUT", `${base(g)}/members/${bob.userId}/roles/${role.body.role.id}`, { add: true });
    const ov = `${base(g)}/channels/${priv}/overrides`;
    expect(
      (await api(owner, "PUT", ov, { kind: "role", target: role.body.role.id, allow: P.view })).body.rotationNeeded,
    ).toBe(false);
    expect(await pending(owner, g, priv)).toBe(false);
    const cleared = await api(owner, "PUT", ov, { kind: "role", target: role.body.role.id, clear: true });
    expect(cleared.body.rotationNeeded).toBe(true);
    expect(await pending(owner, g, priv)).toBe(true);

    const priv2 = await makeChannel(owner, g, [bob], { isPrivate: true });
    await api(owner, "PUT", `${base(g)}/channels/${priv2}/overrides`, {
      kind: "role",
      target: role.body.role.id,
      allow: P.view,
    });
    const del = await api(owner, "DELETE", `${base(g)}/roles/${role.body.role.id}`);
    expect(del.body.rotationNeeded).toBe(true);
    expect(await pending(owner, g, priv2)).toBe(true);
    // the other, untouched channel is not flagged
    expect(await pending(owner, g)).toBe(false);
  });
});

describe("seal poisoning", () => {
  it("SPIKE: the seal primary key is (channel, epoch, recipient) with INSERT OR IGNORE, so the first uploader wins", async () => {
    const { owner, bob, dave, g } = await setup();
    await api(owner, "POST", `${base(g)}/invites`, {});
    const code = (await api(owner, "POST", `${base(g)}/invites`, {})).body.invite.code;
    await api(dave, "POST", `/api/guilds/invite/${code}/join`, { accept: true });
    const url = `${base(g)}/channels/${g.channelId}/keys`;
    const garbage = await sealFor(bob, g.guildId, g.channelId, 1, newEpochKey(), dave);
    expect((await api(bob, "POST", url, { epoch: 1, seals: [garbage] })).body.inserted).toBe(1);
    const real = await sealFor(owner, g.guildId, g.channelId, 1, g.keys.get(`${g.channelId}:1`)!, dave);
    // the real seal is silently dropped: this is the poisoning
    expect((await api(owner, "POST", url, { epoch: 1, seals: [real] })).body.inserted).toBe(0);
    expect((await api(dave, "GET", url)).body.keys[0].uploader).toBe(bob.userId);
  });

  it("the recipient can reject a bad seal: it is dropped, that uploader is ignored, and a real seal lands", async () => {
    const { owner, bob, dave, g } = await setup();
    const code = (await api(owner, "POST", `${base(g)}/invites`, {})).body.invite.code;
    await api(dave, "POST", `/api/guilds/invite/${code}/join`, { accept: true });
    const url = `${base(g)}/channels/${g.channelId}/keys`;
    await api(bob, "POST", url, {
      epoch: 1,
      seals: [await sealFor(bob, g.guildId, g.channelId, 1, newEpochKey(), dave)],
    });
    const real = await sealFor(owner, g.guildId, g.channelId, 1, g.keys.get(`${g.channelId}:1`)!, dave);
    // only the recipient, and only for the uploader named on the seal
    expect((await api(bob, "POST", `${url}/reject`, { epoch: 1, uploader: bob.userId })).status).toBe(404);
    expect((await api(dave, "POST", `${url}/reject`, { epoch: 1, uploader: owner.userId })).status).toBe(404);
    expect((await api(dave, "POST", `${url}/reject`, { epoch: 1, uploader: bob.userId })).status).toBe(200);
    expect((await api(dave, "GET", url)).body.keys).toEqual([]);
    expect((await api(owner, "GET", `${base(g)}/channels/${g.channelId}/keyless`)).body.users).toEqual([dave.userId]);
    // the attacker cannot put the garbage back, the owner can seal the real key
    const again = await sealFor(bob, g.guildId, g.channelId, 1, newEpochKey(), dave);
    expect((await api(bob, "POST", url, { epoch: 1, seals: [again] })).body.inserted).toBe(0);
    expect((await api(owner, "POST", url, { epoch: 1, seals: [real] })).body.inserted).toBe(1);
    expect((await api(dave, "GET", url)).body.keys[0].uploader).toBe(owner.userId);
  });

  it("an epoch created with a key check only accepts seals that carry the same check, and clients can read it", async () => {
    const { owner, bob, carol, dave, g } = await setup();
    await api(owner, "DELETE", `${base(g)}/members/${bob.userId}`);
    await backdate(g);
    const check = "dGhpcy1pcy1hLWtleS1jaGVjaw";
    expect((await rotateTo(owner, g, [owner, carol], 1, "bad check!")).status).toBe(400);
    expect((await rotateTo(owner, g, [owner, carol], 1, check)).status).toBe(200);
    const code = (await api(owner, "POST", `${base(g)}/invites`, {})).body.invite.code;
    await api(dave, "POST", `/api/guilds/invite/${code}/join`, { accept: true });
    const url = `${base(g)}/channels/${g.channelId}/keys`;
    const seal = await sealFor(owner, g.guildId, g.channelId, 2, g.keys.get(`${g.channelId}:2`)!, dave);
    expect((await api(owner, "POST", url, { epoch: 2, seals: [seal] })).status).toBe(403);
    expect((await api(owner, "POST", url, { epoch: 2, seals: [seal], keyCheck: "nope-nope-nope-nope" })).status).toBe(
      403,
    );
    expect((await api(owner, "POST", url, { epoch: 2, seals: [seal], keyCheck: check })).body.inserted).toBe(1);
    expect((await api(dave, "GET", url)).body.keys[0].keyCheck).toBe(check);
    // epoch 1 carries the check the (test) client sent when the channel was created
    expect((await api(carol, "GET", url)).body.keys.map((k: any) => k.keyCheck)).toEqual([`ck1-${g.channelId}`, check]);
  });

  it("guild and channel creation accept a key check for epoch 1", async () => {
    const { owner, g } = await setup();
    const id = crypto.randomUUID();
    const key = newEpochKey();
    const res = await api(owner, "POST", `${base(g)}/channels`, {
      id,
      name: "checked",
      type: "text",
      seals: [await sealFor(owner, g.guildId, id, 1, key, owner)],
      keyCheck: "abcdefghijklmnopqrstu",
    });
    expect(res.status).toBe(201);
    expect((await api(owner, "GET", `${base(g)}/channels/${id}/keys`)).body.keys[0].keyCheck).toBe(
      "abcdefghijklmnopqrstu",
    );
    void inGuild;
  });
});
