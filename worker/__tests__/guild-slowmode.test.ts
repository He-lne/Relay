import { beforeEach, describe, expect, it } from "vitest";
import { api } from "./helpers";
import { addToGuild, base, channelInfo, makeGuild, registerMember, resetDb, sayWith } from "./guild-phase4-helpers";

beforeEach(resetDb);

async function setup() {
  const owner = await registerMember("owner");
  const bob = await registerMember("bobby");
  const g = await makeGuild(owner);
  await addToGuild(owner, bob, g);
  return { owner, bob, g };
}
const patch = (m: any, g: any, slowMode: number) => api(m, "PATCH", `${base(g)}/channels/${g.channelId}`, { slowMode });

describe("slow mode", () => {
  it("is set by manageChannels, validated 0-21600, and shown in ChannelInfo", async () => {
    const { owner, bob, g } = await setup();
    expect((await patch(bob, g, 10)).status).toBe(404);
    expect((await patch(owner, g, 21601)).status).toBe(400);
    expect((await patch(owner, g, -1)).status).toBe(400);
    expect((await patch(owner, g, 30)).status).toBe(200);
    expect((await channelInfo(bob, g)).slowMode).toBe(30);
  });

  it("rejects a second send inside the window with 429, exempts managers, lifts at 0", async () => {
    const { owner, bob, g } = await setup();
    await patch(owner, g, 60);
    expect((await sayWith(bob, g, "one")).status).toBe(201);
    const second = await sayWith(bob, g, "two");
    expect(second.status).toBe(429);
    expect(second.body.error).toMatch(/slow mode/i);
    // owner is exempt
    expect((await sayWith(owner, g, "a")).status).toBe(201);
    expect((await sayWith(owner, g, "b")).status).toBe(201);
    await patch(owner, g, 0);
    expect((await sayWith(bob, g, "three")).status).toBe(201);
  });

  it("holds under parallel sends from one person (only one gets through)", async () => {
    const { owner, bob, g } = await setup();
    await patch(owner, g, 60);
    const res = await Promise.all([1, 2, 3, 4, 5].map((i) => sayWith(bob, g, "p" + i)));
    expect(res.filter((r) => r.status === 201).length).toBe(1);
    expect(res.filter((r) => r.status === 429).length).toBe(4);
  });

  it("a failed send does not burn the slot", async () => {
    const { owner, bob, g } = await setup();
    await patch(owner, g, 60);
    const bad = await sayWith(bob, g, "x", { mentions: { users: [crypto.randomUUID()], roles: [], everyone: false } });
    expect(bad.status).toBe(400);
    expect((await sayWith(bob, g, "ok")).status).toBe(201);
  });
});
