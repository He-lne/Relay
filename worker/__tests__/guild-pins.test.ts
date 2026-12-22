import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { api } from "./helpers";
import { openSocket } from "./guild-helpers";
import { addToGuild, base, makeGuild, registerMember, resetDb, sayWith } from "./guild-phase4-helpers";

beforeEach(resetDb);

async function setup() {
  const owner = await registerMember("owner");
  const bob = await registerMember("bobby");
  const g = await makeGuild(owner);
  await addToGuild(owner, bob, g);
  return { owner, bob, g };
}
const pinUrl = (g: { guildId: string; channelId: string }, id?: number) =>
  `/api/guilds/${g.guildId}/channels/${g.channelId}/pins${id ? `/${id}` : ""}`;

describe("pins", () => {
  it("manageMessages pins, anyone who can view lists, unpin works", async () => {
    const { owner, bob, g } = await setup();
    const id = (await sayWith(bob, g, "keep")).body.message.id as number;
    expect((await api(bob, "POST", pinUrl(g, id))).status).toBe(403);
    expect((await api(owner, "POST", pinUrl(g, id))).status).toBe(200);
    expect((await api(owner, "POST", pinUrl(g, id))).status).toBe(200); // idempotent
    const list = await api(bob, "GET", pinUrl(g));
    expect(list.status).toBe(200);
    expect(list.body.messages.map((m: { id: number }) => m.id)).toEqual([id]);
    expect((await api(bob, "DELETE", pinUrl(g, id))).status).toBe(403);
    expect((await api(owner, "DELETE", pinUrl(g, id))).status).toBe(200);
    expect((await api(bob, "GET", pinUrl(g))).body.messages).toEqual([]);
  });

  it("404 for unknown messages and outsiders", async () => {
    const { owner, g } = await setup();
    expect((await api(owner, "POST", pinUrl(g, 999999))).status).toBe(404);
    const out = await registerMember("outsider");
    expect((await api(out, "GET", pinUrl(g))).status).toBe(404);
  });

  it("caps at 50 per channel", async () => {
    const { owner, g } = await setup();
    const ns = (env as any).GUILD as { get(id: unknown): unknown; idFromName(n: string): unknown };
    await (runInDurableObject as any)(ns.get(ns.idFromName(g.guildId)), async (inst: any) => {
      const idx = inst.authorIdx(owner.userId);
      const ids: number[] = [];
      for (let i = 0; i < 51; i++)
        ids.push(
          inst.sql
            .exec(
              "INSERT INTO messages (channel_id, author, body, created_at, epoch, client_id) VALUES (?1, ?2, 'b', 1, 1, 'c') RETURNING id",
              g.channelId,
              idx,
            )
            .one().id,
        );
      for (let i = 0; i < 50; i++) {
        inst.buckets.clear(); // the per-user rate limit is not what this test is about
        inst.pinMessage(owner.userId, g.channelId, ids[i]);
      }
      inst.buckets.clear();
      expect(((await inst.pinMessage(owner.userId, g.channelId, ids[50])) as any).__guildError[0]).toBe(400);
    });
  });

  it("deleting a pinned message unpins it", async () => {
    const { owner, g } = await setup();
    const id = (await sayWith(owner, g, "x")).body.message.id as number;
    await api(owner, "POST", pinUrl(g, id));
    await api(owner, "DELETE", `${base(g)}/channels/${g.channelId}/messages/${id}`);
    expect((await api(owner, "GET", pinUrl(g))).body.messages).toEqual([]);
  });

  it("broadcasts a pins event", async () => {
    const { owner, bob, g } = await setup();
    const id = (await sayWith(bob, g, "x")).body.message.id as number;
    const res = await openSocket(bob, g.guildId);
    const ws = res.webSocket!;
    ws.accept();
    const got = new Promise<any>((resolve) =>
      ws.addEventListener("message", (e) => {
        const d = JSON.parse(e.data as string);
        if (d.type === "pins") resolve(d);
      }),
    );
    await api(owner, "POST", pinUrl(g, id));
    expect(await got).toEqual({ type: "pins", channelId: g.channelId, messageId: id, pinned: true });
  });
});
