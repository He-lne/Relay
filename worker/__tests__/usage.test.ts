import { beforeEach, describe, expect, it } from "vitest";
import { addUsage, DAILY_BUDGET, readUsage } from "../usage";
import { api, db, register } from "./helpers";
import { env } from "cloudflare:test";

const e = env as unknown as Parameters<typeof addUsage>[0];

beforeEach(async () => {
  await db.batch([db.prepare("DELETE FROM usage_daily"), db.prepare("DELETE FROM users")]);
});

describe("usage meter", () => {
  it("adds up in one row per day and reports warning levels", async () => {
    await addUsage(e, { messages: 10 });
    await addUsage(e, { messages: Math.ceil(DAILY_BUDGET.messages * 0.7), r2Puts: 1 });
    const u = await readUsage(e);
    expect(u.days).toHaveLength(1);
    expect(u.today.messages).toBe(10 + Math.ceil(DAILY_BUDGET.messages * 0.7));
    expect(u.levels.messages).toBe("warn");
    expect(u.levels.r2Puts).toBe("ok");
    await addUsage(e, { messages: DAILY_BUDGET.messages });
    expect((await readUsage(e)).levels.messages).toBe("critical");
  });

  it("is visible to admins only", async () => {
    const user = await register("plainuser");
    expect((await api(user, "GET", "/api/admin/usage")).status).toBeGreaterThanOrEqual(401);
    expect((await api(user, "GET", "/api/admin/usage")).status).toBeLessThan(500);
  });
});

describe("one threshold set", () => {
  it("warns from 70 % and goes critical from 80 % of the day cap, and egressLevel agrees", async () => {
    const { egressLevel, WARN_AT, CRITICAL_AT } = await import("../usage");
    expect([WARN_AT, CRITICAL_AT]).toEqual([0.7, 0.8]);
    expect([0.5, 0.7, 0.79, 0.8, 0.99, 1].map(egressLevel)).toEqual([
      "ok",
      "warn",
      "warn",
      "critical",
      "critical",
      "full",
    ]);
    await addUsage(e, { voiceKb: DAILY_BUDGET.voiceKb * 0.8 });
    expect((await readUsage(e)).levels.voiceKb).toBe("critical");
  });
});
