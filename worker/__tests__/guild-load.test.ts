import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

/**
 * Load/budget test: 30 people each send a burst of messages straight into one Guild. The DO's own SQLite
 * counts rows written; the free-plan design needs <= 2 per message (row + channel index), plus 2 once per new
 * author. Run time is seconds, not an hour: row counts do not depend on wall-clock time.
 */
describe("guild write budget", () => {
  it("costs at most 2 rows written per message across 30 users", async () => {
    const ns = (env as any).GUILD as { get(id: unknown): unknown; idFromName(n: string): unknown };
    const stub = ns.get(ns.idFromName("load-test-guild")) as any;
    const cipher = (i: number) => `e2e1.${"A".repeat(16)}.${String(i).padStart(22, "B")}`;
    const users = 30;
    const perUser = 8;
    const result = await (runInDurableObject as any)(stub, async (instance: any) => {
      const channel = "00000000-0000-4000-8000-000000000001";
      await instance.init("load-test-guild", "u0", {
        id: channel,
        name: "general",
        type: "text",
        categoryId: null,
        topic: "",
        isPrivate: false,
        seals: [{ recipient: "u0", sealed: "s", uploader: "u0", sig: "g" }],
      });
      for (let u = 1; u < users; u++) await instance.addMember(`u${u}`);
      const cursors: { rowsWritten: number }[] = [];
      const real = instance.sql.exec.bind(instance.sql);
      instance.sql.exec = (...args: unknown[]) => {
        const c = real(...args);
        cursors.push(c);
        return c;
      };
      let sent = 0;
      for (let u = 0; u < users; u++) {
        for (let i = 0; i < perUser; i++) {
          await instance.send(`u${u}`, channel, { body: cipher(sent), epoch: 1, clientId: "abcdefgh", replyTo: null });
          sent++;
        }
      }
      return { sent, rows: cursors.reduce((n, c) => n + c.rowsWritten, 0), pending: instance.pendingMsgs as number };
    });
    expect(result.sent).toBe(users * perUser);
    const allowed = 2 * result.sent + 2 * users;
    expect(result.rows).toBeGreaterThanOrEqual(result.sent); // the counter really counts
    expect(result.rows).toBeLessThanOrEqual(allowed);
    // usage meter is flushed in batches of 25, never per message
    expect(result.pending).toBeLessThan(25);
  });
});
