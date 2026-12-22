import { beforeEach, describe, expect, it } from "vitest";
import { MOD_LIMITS } from "../../shared/moderation";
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
const url = (g: TestGuild, id: number) => `${base(g)}/channels/${g.channelId}/messages/${id}/report`;
const file = (m: Member, g: TestGuild, id: number, body: object = { reason: "spam" }) =>
  api(m, "POST", url(g, id), body);
const post = async (m: Member, g: TestGuild, text: string) => (await say(m, g, text)).body.message.id as number;
const queue = (m: Member, g: TestGuild, qs = "") => api(m, "GET", `${base(g)}/reports${qs}`);

describe("filing a report", () => {
  it("snapshots the stored ciphertext, which survives edit and delete", async () => {
    const { mod, bob, carol, g } = await setup();
    const id = await post(bob, g, "something nasty");
    const stored = (await api(carol, "GET", `${base(g)}/channels/${g.channelId}/messages`)).body.messages[0];
    const res = await file(carol, g, id, { reason: "harassment", note: "see this" });
    expect(res.status).toBe(201);
    await api(bob, "DELETE", `${base(g)}/channels/${g.channelId}/messages/${id}`);
    const list = (await queue(mod, g)).body;
    expect(list.reports).toHaveLength(1);
    expect(list.open).toBe(1);
    const r = list.reports[0];
    expect(r).toMatchObject({
      channelId: g.channelId,
      messageId: id,
      reporter: carol.userId,
      author: bob.userId,
      reason: "harassment",
      note: "see this",
      status: "open",
    });
    expect(r.snapshot).toMatchObject({
      body: stored.body,
      epoch: stored.epoch,
      clientId: stored.clientId,
      createdAt: stored.createdAt,
    });
    expect(JSON.stringify(r)).not.toContain("something nasty");
  });

  it("accepts no plaintext field: unknown fields are rejected, only reason and note exist", async () => {
    const { bob, carol, g } = await setup();
    const id = await post(bob, g, "x");
    expect((await file(carol, g, id, { reason: "spam", text: "he said ..." })).status).toBe(400);
    expect((await file(carol, g, id, { reason: "spam", body: "e2e1.a.b" })).status).toBe(400);
    expect((await file(carol, g, id, { reason: "made-up" })).status).toBe(400);
    expect((await file(carol, g, id, { reason: "spam", note: "n".repeat(201) })).status).toBe(400);
  });

  it("refuses duplicates, your own message, unknown messages and outsiders", async () => {
    const { bob, carol, g } = await setup();
    const id = await post(bob, g, "x");
    expect((await file(carol, g, id)).status).toBe(201);
    expect((await file(carol, g, id)).status).toBe(409);
    expect((await file(bob, g, id)).status).toBe(400);
    expect((await file(carol, g, 999_999)).status).toBe(404);
    const out = await registerMember("outsider");
    expect((await file(out, g, id)).status).toBe(404);
    // `automod` is for moderators only
    const other = await post(bob, g, "y");
    expect((await file(carol, g, other, { reason: "automod" })).status).toBe(403);
  });

  it("limits: 10 per hour per reporter, 100 open per guild", async () => {
    const { owner, bob, carol, g } = await setup();
    const ids = await inGuild(g, (i) => {
      const idx = i.authorIdx(bob.userId);
      return Array.from(
        { length: 11 },
        () =>
          i.sql
            .exec(
              "INSERT INTO messages (channel_id, author, body, created_at, epoch, client_id) VALUES (?1, ?2, 'e2e1.x.y', ?3, 1, 'c') RETURNING id",
              g.channelId,
              idx,
              Date.now(),
            )
            .one().id as number,
      );
    });
    const calm = () => inGuild(g, (i) => i.buckets.clear()); // the per-second burst bucket is a different limit
    for (let n = 0; n < 10; n++) {
      await calm();
      expect((await file(carol, g, ids[n])).status).toBe(201);
      // handled reports free the per-reporter open cap; the hourly count still sees them
      await inGuild(g, (i) => i.sql.exec("UPDATE reports SET status = 'dismissed' WHERE reporter = ?1", carol.userId));
    }
    await calm();
    const eleventh = await file(carol, g, ids[10]);
    expect(eleventh.status).toBe(429);
    expect(eleventh.body.error).toMatch(/too many reports/i);
    // 100 open reports in the guild
    await inGuild(g, (i) => {
      for (let n = 0; n < MOD_LIMITS.reportOpenMax; n++)
        i.sql.exec(
          `INSERT OR IGNORE INTO reports (channel_id, message_id, reporter, author, reason, snap_body, snap_epoch, snap_client, snap_at, at)
           VALUES (?1, ?2, ?3, ?4, 'spam', 'e2e1.a.b', 1, 'c', 0, ?5)`,
          g.channelId,
          50_000 + n,
          `r${n}`,
          bob.userId,
          Date.now() - 2 * 3_600_000,
        );
      i.sql.exec("DELETE FROM reports WHERE reporter = ?1", carol.userId);
    });
    await calm();
    const full = await file(carol, g, ids[10]);
    expect(full.status).toBe(429);
    expect(full.body.error).toMatch(/too many open reports/i);
    void owner;
  });

  it("deletes closed reports older than 30 days in the same write as a new report, at most 20", async () => {
    const { bob, carol, g } = await setup();
    await inGuild(g, (i) => {
      for (let n = 0; n < 30; n++)
        i.sql.exec(
          `INSERT INTO reports (channel_id, message_id, reporter, author, reason, snap_body, snap_epoch, snap_client, snap_at, status, at)
           VALUES (?1, ?2, 'old', ?3, 'spam', 'e2e1.a.b', 1, 'c', 0, 'resolved', ?4)`,
          g.channelId,
          70_000 + n,
          bob.userId,
          Date.now() - 31 * 86_400_000,
        );
    });
    await file(carol, g, await post(bob, g, "x"));
    const left = await inGuild(
      g,
      (i) => i.sql.exec("SELECT COUNT(*) AS n FROM reports WHERE reporter = 'old'").one().n as number,
    );
    expect(left).toBe(10);
  });
});

describe("the queue", () => {
  it("needs manageMessages (403) and filters by status", async () => {
    const { mod, bob, carol, g } = await setup();
    const id = await post(bob, g, "x");
    await file(carol, g, id);
    expect((await queue(carol, g)).status).toBe(403);
    expect((await queue(bob, g)).status).toBe(403);
    expect((await queue(mod, g, "?status=resolved")).body.reports).toEqual([]);
    expect((await queue(mod, g, "?status=nope")).status).toBe(400);
    const rid = (await queue(mod, g)).body.reports[0].id;
    expect((await api(carol, "POST", `${base(g)}/reports/${rid}`, { status: "resolved" })).status).toBe(403);
    expect((await api(mod, "POST", `${base(g)}/reports/${rid}`, { status: "open" })).status).toBe(400);
    const done = await api(mod, "POST", `${base(g)}/reports/${rid}`, { status: "resolved", action: "deleted" });
    expect(done.status).toBe(200);
    expect(done.body.open).toBe(0);
    expect((await queue(mod, g, "?status=resolved")).body.reports[0]).toMatchObject({
      status: "resolved",
      handledBy: mod.userId,
    });
    expect((await queue(mod, g)).body.reports).toEqual([]);
    expect((await api(mod, "POST", `${base(g)}/reports/99999`, { status: "dismissed" })).status).toBe(404);
  });

  it("handling writes an audit row without content; moderators get a reports-open frame", async () => {
    const { owner, mod, bob, carol, g } = await setup();
    const ws = (await openSocket(mod, g.guildId)).webSocket!;
    ws.accept();
    const frames: any[] = [];
    ws.addEventListener("message", (e) => frames.push(JSON.parse(e.data as string)));
    const id = await post(bob, g, "x");
    await file(carol, g, id);
    const rid = (await queue(mod, g)).body.reports[0].id;
    await api(mod, "POST", `${base(g)}/reports/${rid}`, { status: "dismissed" });
    await new Promise((r) => setTimeout(r, 50));
    expect(frames.filter((f) => f.type === "reports-open").map((f) => f.count)).toEqual([1, 0]);
    const rows = (await api(owner, "GET", `${base(g)}/audit`)).body.entries;
    expect(rows[0]).toMatchObject({
      action: "report.handle",
      actor: mod.userId,
      target: bob.userId,
      meta: { status: "dismissed", action: "none", mid: id },
    });
    ws.close();
  });
});
