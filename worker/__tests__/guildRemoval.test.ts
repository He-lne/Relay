import { beforeEach, describe, expect, it } from "vitest";
import { P } from "../../shared/permissions";
import { api } from "./helpers";
import {
  addToGuild,
  base,
  inGuild,
  makeChannel,
  makeGuild,
  openSocket,
  registerMember,
  reset,
  roleFor,
  say,
  type Member,
  type TestGuild,
} from "./guild-mod-helpers";

beforeEach(reset);

async function setup() {
  const [owner, mod, bob, carol] = await Promise.all(["owner", "moddy", "bobby", "carol"].map(registerMember));
  const g = await makeGuild(owner);
  for (const m of [mod, bob, carol]) await addToGuild(owner, m, g);
  await roleFor(owner, g, mod, "Mods", P.view | P.send | P.manageMessages);
  return { owner, mod, bob, carol, g };
}
const msgs = (g: TestGuild, id = g.channelId) => `${base(g)}/channels/${id}/messages`;
const post = async (m: Member, g: TestGuild, text: string, ch = g.channelId) =>
  (await say(m, g, text, ch)).body.message.id as number;
const bulk = (m: Member, g: TestGuild, ids: number[], extra: object = {}, ch = g.channelId) =>
  api(m, "POST", `${msgs(g, ch)}/bulk-delete`, { ids, ...extra });
const auditRows = async (m: Member, g: TestGuild) => (await api(m, "GET", `${base(g)}/audit`)).body.entries as any[];

describe("edit gating", () => {
  it("an author whose send bit was revoked in the channel cannot edit old messages", async () => {
    const { owner, bob, g } = await setup();
    const id = await post(bob, g, "mine");
    const edit = (n: string) =>
      api(bob, "PATCH", `${msgs(g)}/${id}`, { body: `e2e1.${"A".repeat(16)}.${n.padEnd(24, "B")}`, epoch: 1 });
    expect((await edit("a")).status).toBe(200);
    await api(owner, "PUT", `${base(g)}/channels/${g.channelId}/overrides`, {
      kind: "user",
      target: bob.userId,
      deny: P.send,
    });
    expect((await edit("b")).status).toBe(403);
    // delete of your own message stays possible
    expect((await api(bob, "DELETE", `${msgs(g)}/${id}`)).status).toBe(200);
  });
});

describe("moderator delete", () => {
  it("manageMessages deletes someone else's message, with an audit row and an optional reason shown to the author", async () => {
    const { owner, mod, bob, carol, g } = await setup();
    const ws = (await openSocket(bob, g.guildId)).webSocket!;
    ws.accept();
    const frames: any[] = [];
    ws.addEventListener("message", (e) => frames.push(JSON.parse(e.data as string)));
    const id = await post(bob, g, "rude");
    expect((await api(carol, "DELETE", `${msgs(g)}/${id}`)).status).toBe(403);
    expect((await api(mod, "DELETE", `${msgs(g)}/${id}`, { reason: "off topic" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(frames.find((f) => f.type === "message-removed")).toMatchObject({ id, reason: "off topic" });
    const [row] = (await auditRows(owner, g)).filter((e) => e.action === "message.delete");
    expect(row).toMatchObject({
      action: "message.delete",
      actor: mod.userId,
      target: bob.userId,
      meta: { ch: g.channelId, mid: id, reason: "off topic" },
    });
    // deleting your own message writes no audit row
    const mine = await post(bob, g, "oops");
    await api(bob, "DELETE", `${msgs(g)}/${mine}`);
    expect((await auditRows(owner, g)).filter((e) => e.action === "message.delete")).toHaveLength(1);
    ws.close();
  });
});

describe("bulk delete", () => {
  it("needs manageMessages in the channel, all or nothing, even for your own messages", async () => {
    const { bob, g } = await setup();
    const id = await post(bob, g, "mine");
    expect((await bulk(bob, g, [id])).status).toBe(403);
    expect((await api(bob, "GET", msgs(g))).body.messages).toHaveLength(1);
  });

  it("caps ids at 25, ignores missing ids and ids from other channels, writes one audit row", async () => {
    const { owner, mod, bob, g } = await setup();
    const side = await makeChannel(owner, g, [mod, bob]);
    const ids: number[] = [];
    for (let n = 0; n < 5; n++) ids.push(await post(bob, g, `m${n}`));
    const other = await post(bob, g, "elsewhere", side);
    expect(
      (
        await bulk(
          mod,
          g,
          Array.from({ length: 26 }, (_, i) => i + 1),
        )
      ).status,
    ).toBe(400);
    expect((await bulk(mod, g, [])).status).toBe(400);
    expect((await bulk(mod, g, ["x" as any])).status).toBe(400);
    const res = await bulk(mod, g, [...ids, other, 999_999, ids[0]], { reason: "cleanup" });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(5);
    expect((await api(bob, "GET", msgs(g))).body.messages).toHaveLength(0);
    expect((await api(bob, "GET", msgs(g, side))).body.messages).toHaveLength(1); // other channel untouched
    const rows = (await auditRows(owner, g)).filter((r) => r.action === "message.bulk_delete");
    expect(rows).toHaveLength(1);
    expect(rows[0].meta).toMatchObject({ ch: g.channelId, count: 5, reason: "cleanup" });
  });

  it("removes reactions, mentions and pins of the deleted messages, with bounded writes", async () => {
    const { owner, mod, bob, g } = await setup();
    const id = await post(bob, g, "pinned");
    await api(owner, "POST", `${base(g)}/channels/${g.channelId}/pins/${id}`);
    await api(owner, "POST", `${msgs(g)}/${id}/reactions`, { emoji: "👍" });
    const written = await inGuild(g, async (i) => {
      let w = 0;
      const orig = i.sql.exec.bind(i.sql);
      i.sql.exec = (...a: any[]) => {
        const c = orig(...a);
        w += c.rowsWritten ?? 0;
        return c;
      };
      await i.bulkDelete(mod.userId, g.channelId, [id], undefined);
      i.sql.exec = orig;
      return w;
    });
    expect(written).toBeLessThanOrEqual(12);
    expect((await api(owner, "GET", `${base(g)}/channels/${g.channelId}/pins`)).body.messages).toEqual([]);
  });

  it("is limited to 3 calls per 10 minutes per moderator", async () => {
    const { mod, bob, g } = await setup();
    for (let n = 0; n < 3; n++) expect((await bulk(mod, g, [await post(bob, g, `x${n}`)])).status).toBe(200);
    const fourth = await bulk(mod, g, [await post(bob, g, "x4")]);
    expect(fourth.status).toBe(429);
  });

  it("broadcasts one bulk-delete frame", async () => {
    const { mod, bob, g } = await setup();
    const ws = (await openSocket(bob, g.guildId)).webSocket!;
    ws.accept();
    const frames: any[] = [];
    ws.addEventListener("message", (e) => frames.push(JSON.parse(e.data as string)));
    const ids = [await post(bob, g, "a"), await post(bob, g, "b")];
    await bulk(mod, g, ids);
    await new Promise((r) => setTimeout(r, 50));
    expect(frames.filter((f) => f.type === "bulk-delete")).toEqual([
      { type: "bulk-delete", channelId: g.channelId, ids },
    ]);
    ws.close();
  });
});
