import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { api } from "./helpers";
import { addToGuild, base, makeGuild, registerMember, resetDb, sayWith } from "./guild-phase4-helpers";

beforeEach(resetDb);

const stubOf = (guildId: string) => {
  const ns = (env as any).GUILD as { get(id: unknown): unknown; idFromName(n: string): unknown };
  return ns.get(ns.idFromName(guildId)) as any;
};
const list = async (m: any, g: any) =>
  (await api(m, "GET", `${base(g)}/channels/${g.channelId}/messages`)).body.messages as { id: number }[];

describe("disappearing messages", () => {
  it("validates ttl, keeps the message until its time, then the alarm deletes it", async () => {
    const owner = await registerMember("owner");
    const bob = await registerMember("bobby");
    const g = await makeGuild(owner);
    await addToGuild(owner, bob, g);
    expect((await sayWith(bob, g, "too short", { ttl: 3 })).status).toBe(400);
    expect((await sayWith(bob, g, "too long", { ttl: 8 * 86_400 })).status).toBe(400);
    const keep = await sayWith(bob, g, "stays");
    const gone = await sayWith(bob, g, "poof", { ttl: 60 });
    expect(gone.status).toBe(201);
    expect((await list(owner, g)).map((m) => m.id)).toContain(gone.body.message.id);
    // Not yet due: the alarm leaves it alone.
    await (runDurableObjectAlarm as any)(stubOf(g.guildId));
    expect((await list(owner, g)).map((m) => m.id)).toContain(gone.body.message.id);
    await (runInDurableObject as any)(stubOf(g.guildId), async (i: any) => {
      i.sql.exec("UPDATE expiry SET at = ?1", Date.now() - 1000);
    });
    expect(await (runDurableObjectAlarm as any)(stubOf(g.guildId))).toBe(true);
    const ids = (await list(owner, g)).map((m) => m.id);
    expect(ids).not.toContain(gone.body.message.id);
    expect(ids).toContain(keep.body.message.id);
  });
});
