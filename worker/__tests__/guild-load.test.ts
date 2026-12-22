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
        keyCheck: "ck1-load-test-key-check",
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
          await instance.send(`u${u}`, channel, {
            body: cipher(sent),
            epoch: 1,
            clientId: `client-${sent}`,
            replyTo: null,
          });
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

  it("mention messages cost 2 + users + roles + everyone rows, never one per member", async () => {
    const ns = (env as any).GUILD as { get(id: unknown): unknown; idFromName(n: string): unknown };
    const stub = ns.get(ns.idFromName("load-test-mentions")) as any;
    const cipher = (i: number) => `e2e1.${"A".repeat(16)}.${String(i).padStart(22, "B")}`;
    const rows = await (runInDurableObject as any)(stub, async (instance: any) => {
      const channel = "00000000-0000-4000-8000-000000000002";
      await instance.init("load-test-mentions", "u0", {
        id: channel,
        name: "general",
        type: "text",
        categoryId: null,
        topic: "",
        isPrivate: false,
        seals: [{ recipient: "u0", sealed: "s", uploader: "u0", sig: "g" }],
        keyCheck: "ck1-load-test-key-check",
      });
      for (let u = 1; u <= 30; u++) await instance.addMember(`u${u}`);
      const role = await instance.createRole("u0", { name: "Crew", color: null, perms: 3 });
      await instance.send("u0", channel, { body: cipher(0), epoch: 1, clientId: `warm-0000`, replyTo: null }); // warm author row
      const real = instance.sql.exec.bind(instance.sql);
      const cursors: { rowsWritten: number }[] = [];
      instance.sql.exec = (...a: unknown[]) => {
        const c = real(...a);
        cursors.push(c);
        return c;
      };
      const cost = async (mentions: unknown | undefined, i: number) => {
        cursors.length = 0;
        await instance.send("u0", channel, {
          body: cipher(i),
          epoch: 1,
          clientId: "abcdefgh",
          replyTo: null,
          mentions,
        });
        return cursors.reduce((n, c) => n + c.rowsWritten, 0);
      };
      const users = Array.from({ length: 10 }, (_, i) => `u${i + 1}`);
      const out = {
        plain: await cost(undefined, 1),
        ten: await cost({ users, roles: [], everyone: false }, 2),
        everyone: await cost({ users: [], roles: [], everyone: true }, 3),
        all: await cost({ users, roles: [role.id], everyone: true }, 4),
      };
      return out;
    });
    expect(rows.plain).toBeLessThanOrEqual(2);
    expect(rows.ten).toBeLessThanOrEqual(2 + 10);
    expect(rows.everyone).toBeLessThanOrEqual(2 + 1);
    expect(rows.all).toBeLessThanOrEqual(2 + 10 + 1 + 1);
  });
});
