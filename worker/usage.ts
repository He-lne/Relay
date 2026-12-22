import { BOT_LIMITS } from "../shared/bots";
import type { Env } from "./env";

/** Relay's daily budget, a share of the free plan (see ~/Anas/Claude/references/cf-free-tier.md, Relay column). */
export const DAILY_BUDGET = {
  messages: 8000,
  r2Puts: 2600,
  uploadBytes: 1024 * 1024 * 1024,
  /** Voice egress in decimal kB: 25 GB a day, a safety net (docs/DECISIONS.md "Realtime egress"). */
  voiceKb: 25_000_000,
  /** Plaintext posts by webhooks and bots, all servers together (Phase 8h/8i). */
  plainPosts: BOT_LIMITS.perDayApp,
} as const;
/** Voice egress over the last 30 days: 850 GB of the account's 1000 GB/month (CyberBuns keeps 150 GB). */
export const MONTHLY_VOICE_KB = 850_000_000;

export interface UsageDelta {
  messages?: number;
  r2Puts?: number;
  uploadBytes?: number;
  voiceKb?: number;
  plainPosts?: number;
}

const today = () => new Date().toISOString().slice(0, 10);

/** One D1 row write. Callers batch (the Guild flushes every 25 messages) so this is never per message. */
export async function addUsage(env: Env, delta: UsageDelta): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO usage_daily (day, messages, r2_puts, upload_bytes, voice_kb, plain_posts) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(day) DO UPDATE SET messages = messages + ?2, r2_puts = r2_puts + ?3, upload_bytes = upload_bytes + ?4,
       voice_kb = voice_kb + ?5, plain_posts = plain_posts + ?6`,
  )
    .bind(
      today(),
      delta.messages ?? 0,
      delta.r2Puts ?? 0,
      delta.uploadBytes ?? 0,
      Math.round(delta.voiceKb ?? 0),
      delta.plainPosts ?? 0,
    )
    .run();
}

/**
 * ONE threshold set for every meter and every place that shows it (admin page, the `egress` field of GET voice/state,
 * the `voice-egress` event, video admission): warn from 70 % of the day cap, critical from 80 %.
 * For voice egress "critical" is also where VIDEO stops (new pulls refused, running pulls closed); voice itself
 * runs to 100 % ("full").
 */
export const WARN_AT = 0.7;
export const CRITICAL_AT = 0.8;
export type Level = "ok" | "warn" | "critical";
const level = (used: number, budget: number): Level =>
  used >= budget * CRITICAL_AT ? "critical" : used >= budget * WARN_AT ? "warn" : "ok";

export type EgressLevel = Level | "full";
/** Fraction of the binding voice meter (today vs 25 GB, last 30 days vs 850 GB) to the level clients see. */
export const egressLevel = (fraction: number): EgressLevel =>
  fraction >= 1 ? "full" : fraction >= CRITICAL_AT ? "critical" : fraction >= WARN_AT ? "warn" : "ok";

export async function readUsage(env: Env) {
  const { results } = await env.DB.prepare(
    "SELECT day, messages, r2_puts AS r2Puts, upload_bytes AS uploadBytes, voice_kb AS voiceKb FROM usage_daily ORDER BY day DESC LIMIT 7",
  ).all<{ day: string; messages: number; r2Puts: number; uploadBytes: number; voiceKb: number }>();
  const now = results.find((r) => r.day === today()) ?? {
    day: today(),
    messages: 0,
    r2Puts: 0,
    uploadBytes: 0,
    voiceKb: 0,
  };
  return {
    budget: DAILY_BUDGET,
    today: now,
    levels: {
      messages: level(now.messages, DAILY_BUDGET.messages),
      r2Puts: level(now.r2Puts, DAILY_BUDGET.r2Puts),
      uploadBytes: level(now.uploadBytes, DAILY_BUDGET.uploadBytes),
      voiceKb: level(now.voiceKb, DAILY_BUDGET.voiceKb),
    },
    days: results,
  };
}

/**
 * True per meter once today's usage reached the whole day budget (the Guild then refuses new work). `voice` is true
 * when today's voice egress passed its day cap OR the last 30 days passed the month cap.
 */
export async function exceeded(env: Env): Promise<{
  messages: boolean;
  r2Puts: boolean;
  voice: boolean;
  /** Today's plaintext posts (webhooks, bots) reached the app-wide cap. */
  plain: boolean;
  /** The app owner switched webhooks and bots off (site setting "bots"). */
  botsOff: boolean;
  /** Today's and the last 30 days' voice+video egress in decimal kB (D1 only, not the Guild's unflushed part). */
  voiceDayKb: number;
  voiceMonthKb: number;
}> {
  const since = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
  const { results } = await env.DB.prepare(
    "SELECT day, messages, r2_puts AS r2Puts, voice_kb AS voiceKb, plain_posts AS plain FROM usage_daily WHERE day >= ?1",
  )
    .bind(since)
    .all<{ day: string; messages: number; r2Puts: number; voiceKb: number; plain: number }>();
  const off = await env.DB.prepare("SELECT value FROM site_settings WHERE key = 'bots'").first<{ value: string }>();
  const row = results.find((r) => r.day === today());
  const month = results.reduce((n, r) => n + r.voiceKb, 0);
  return {
    voiceDayKb: row?.voiceKb ?? 0,
    voiceMonthKb: month,
    messages: (row?.messages ?? 0) >= DAILY_BUDGET.messages,
    r2Puts: (row?.r2Puts ?? 0) >= DAILY_BUDGET.r2Puts,
    plain: (row?.plain ?? 0) >= DAILY_BUDGET.plainPosts,
    botsOff: off?.value === "off",
    voice: (row?.voiceKb ?? 0) >= DAILY_BUDGET.voiceKb || month >= MONTHLY_VOICE_KB,
  };
}
