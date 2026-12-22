import { beforeEach, describe, expect, it } from "vitest";
import { P } from "../../shared/permissions";
import { api } from "./helpers";
import { addToGuild, base, channelInfo, makeGuild, registerMember, resetDb, sayWith } from "./guild-phase4-helpers";

beforeEach(resetDb);

async function setup() {
  const owner = await registerMember("owner");
  const bob = await registerMember("bobby");
  const carol = await registerMember("carol");
  const g = await makeGuild(owner);
  for (const m of [bob, carol]) await addToGuild(owner, m, g);
  return { owner, bob, carol, g };
}

describe("mentions", () => {
  it("counts a user mention as unread mention until markRead", async () => {
    const { owner, bob, carol, g } = await setup();
    const sent = await sayWith(owner, g, "hi bob", { mentions: { users: [bob.userId], roles: [], everyone: false } });
    expect(sent.status).toBe(201);
    expect(sent.body.message.mentions).toEqual({ users: [bob.userId], roles: [], everyone: false });
    expect((await channelInfo(bob, g)).mentions).toBe(1);
    expect((await channelInfo(carol, g)).mentions).toBe(0);
    expect((await channelInfo(owner, g)).mentions).toBe(0);
    const listed = await api(bob, "GET", `${base(g)}/channels/${g.channelId}/messages`);
    expect(listed.body.messages[0].mentions.users).toEqual([bob.userId]);
    await api(bob, "POST", `${base(g)}/channels/${g.channelId}/read`, { messageId: sent.body.message.id });
    expect((await channelInfo(bob, g)).mentions).toBe(0);
  });

  it("messages without mentions have no mentions payload noise", async () => {
    const { owner, g } = await setup();
    const sent = await sayWith(owner, g, "plain");
    expect(sent.body.message.mentions).toEqual({ users: [], roles: [], everyone: false });
  });

  it("rejects non-members, users who cannot view, bad roles and over-limit lists", async () => {
    const { owner, bob, g } = await setup();
    const stranger = await registerMember("stranger");
    const m = (users: string[], roles: string[] = [], everyone = false) => ({ mentions: { users, roles, everyone } });
    expect((await sayWith(owner, g, "x", m([stranger.userId]))).status).toBe(400);
    expect((await sayWith(owner, g, "x", m([], [crypto.randomUUID()]))).status).toBe(400);
    expect((await sayWith(owner, g, "x", m([bob.userId, bob.userId]))).status).toBe(400); // duplicates
    expect((await sayWith(owner, g, "x", m(Array.from({ length: 11 }, () => crypto.randomUUID())))).status).toBe(400);
    expect(
      (
        await sayWith(
          owner,
          g,
          "x",
          m(
            [],
            Array.from({ length: 6 }, () => crypto.randomUUID()),
          ),
        )
      ).status,
    ).toBe(400);
    // hide the channel from @everyone: bob can no longer be mentioned there
    await api(owner, "PUT", `${base(g)}/channels/${g.channelId}/overrides`, {
      kind: "role",
      target: "everyone",
      allow: 0,
      deny: P.view,
    });
    expect((await sayWith(owner, g, "x", m([bob.userId]))).status).toBe(400);
  });

  it("everyone and roles need mentionAll", async () => {
    const { owner, bob, g } = await setup();
    const role = await api(owner, "POST", `${base(g)}/roles`, { name: "Crew", perms: P.view | P.send });
    const roleId = role.body.role.id as string;
    const ev = { mentions: { users: [], roles: [], everyone: true } };
    const rl = { mentions: { users: [], roles: [roleId], everyone: false } };
    expect((await sayWith(bob, g, "x", ev)).status).toBe(403);
    expect((await sayWith(bob, g, "x", rl)).status).toBe(403);
    expect((await sayWith(owner, g, "x", ev)).status).toBe(201);
  });

  it("@everyone counts for others but not the author; role mentions count only for holders", async () => {
    const { owner, bob, carol, g } = await setup();
    const role = await api(owner, "POST", `${base(g)}/roles`, { name: "Crew", perms: P.view | P.send });
    const roleId = role.body.role.id as string;
    await api(owner, "PUT", `${base(g)}/members/${bob.userId}/roles/${roleId}`, { add: true });
    await sayWith(owner, g, "all", { mentions: { users: [], roles: [], everyone: true } });
    await sayWith(owner, g, "crew", { mentions: { users: [], roles: [roleId], everyone: false } });
    expect((await channelInfo(bob, g)).mentions).toBe(2);
    expect((await channelInfo(carol, g)).mentions).toBe(1);
    expect((await channelInfo(owner, g)).mentions).toBe(0);
  });

  it("deleting a message removes its mention", async () => {
    const { owner, bob, g } = await setup();
    const sent = await sayWith(owner, g, "hi", { mentions: { users: [bob.userId], roles: [], everyone: false } });
    await api(owner, "DELETE", `${base(g)}/channels/${g.channelId}/messages/${sent.body.message.id}`);
    expect((await channelInfo(bob, g)).mentions).toBe(0);
  });
});
