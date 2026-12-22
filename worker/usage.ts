import type { Env } from "./env";

/** Relay's daily budget, a share of the free plan (see ~/Anas/Claude/references/cf-free-tier.md, Relay column). */
export const DAILY_BUDGET = { messages: 8000, r2Puts: 2600, uploadBytes: 1024 * 1024 * 1024 } as const;

export interface UsageDelta {
  messages?: number;
  r2Puts?: number;
  uploadBytes?: number;
}

const today = () => new Date().toISOString().slice(0, 10);

/** One D1 row write. Callers batch (the Guild flushes every 25 messages) so this is never per message. */
export async function addUsage(env: Env, delta: UsageDelta): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO usage_daily (day, messages, r2_puts, upload_bytes) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(day) DO UPDATE SET messages = messages + ?2, r2_puts = r2_puts + ?3, upload_bytes = upload_bytes + ?4`,
  )
    .bind(today(), delta.messages ?? 0, delta.r2Puts ?? 0, delta.uploadBytes ?? 0)
    .run();
}

export type Level = "ok" | "warn" | "critical";
const level = (used: number, budget: number): Level =>
  used >= budget * 0.9 ? "critical" : used >= budget * 0.7 ? "warn" : "ok";

export async function readUsage(env: Env) {
  const { results } = await env.DB.prepare(
    "SELECT day, messages, r2_puts AS r2Puts, upload_bytes AS uploadBytes FROM usage_daily ORDER BY day DESC LIMIT 7",
  ).all<{ day: string; messages: number; r2Puts: number; uploadBytes: number }>();
  const now = results.find((r) => r.day === today()) ?? { day: today(), messages: 0, r2Puts: 0, uploadBytes: 0 };
  return {
    budget: DAILY_BUDGET,
    today: now,
    levels: {
      messages: level(now.messages, DAILY_BUDGET.messages),
      r2Puts: level(now.r2Puts, DAILY_BUDGET.r2Puts),
      uploadBytes: level(now.uploadBytes, DAILY_BUDGET.uploadBytes),
    },
    days: results,
  };
}

/** True per meter once today's usage reached the whole day budget (the Guild then refuses new work). */
export async function exceeded(env: Env): Promise<{ messages: boolean; r2Puts: boolean }> {
  const row = await env.DB.prepare("SELECT messages, r2_puts AS r2Puts FROM usage_daily WHERE day = ?1")
    .bind(today())
    .first<{ messages: number; r2Puts: number }>();
  return {
    messages: (row?.messages ?? 0) >= DAILY_BUDGET.messages,
    r2Puts: (row?.r2Puts ?? 0) >= DAILY_BUDGET.r2Puts,
  };
}
