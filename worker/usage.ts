import { BOT_LIMITS } from "../shared/bots";
import { dayKey, daysAgoKey } from "../shared/day";
import type { Env } from "./env";
import { readSiteSettings } from "./features";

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

const today = () => dayKey();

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

/** Voice kB of the 29 days before today, summed at most once an hour per isolate (and again after midnight). */
let prior: { day: string; at: number; kb: number } | null = null;
export const resetUsageCache = (): void => {
  prior = null;
};
async function priorVoiceKb(env: Env, fresh: boolean): Promise<number> {
  const day = today();
  if (!fresh && prior && prior.day === day && Date.now() - prior.at < 3_600_000) return prior.kb;
  const r = await env.DB.prepare(
    "SELECT COALESCE(SUM(voice_kb), 0) AS kb FROM usage_daily WHERE day >= ?1 AND day < ?2",
  )
    .bind(daysAgoKey(29), day)
    .first<{ kb: number }>();
  prior = { day, at: Date.now(), kb: r?.kb ?? 0 };
  return prior.kb;
}

/**
 * True per meter once today's usage reached the whole day budget (the Guild then refuses new work). `voice` is true
 * when today's voice egress passed its day cap OR the last 30 days passed the month cap.
 */
export async function exceeded(
  env: Env,
  fresh = false,
): Promise<{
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
  // One row read for today; the 29 earlier days' voice total changes slowly, so it is summed once an hour; the
  // bots switch comes from the cached site settings (no query of its own).
  const [row, before, site] = await Promise.all([
    env.DB.prepare(
      "SELECT messages, r2_puts AS r2Puts, voice_kb AS voiceKb, plain_posts AS plain FROM usage_daily WHERE day = ?1",
    )
      .bind(today())
      .first<{ messages: number; r2Puts: number; voiceKb: number; plain: number }>(),
    priorVoiceKb(env, fresh),
    readSiteSettings(env, fresh),
  ]);
  const month = before + (row?.voiceKb ?? 0);
  return {
    voiceDayKb: row?.voiceKb ?? 0,
    voiceMonthKb: month,
    messages: (row?.messages ?? 0) >= DAILY_BUDGET.messages,
    r2Puts: (row?.r2Puts ?? 0) >= DAILY_BUDGET.r2Puts,
    plain: (row?.plain ?? 0) >= DAILY_BUDGET.plainPosts,
    botsOff: !site.bots,
    voice: (row?.voiceKb ?? 0) >= DAILY_BUDGET.voiceKb || month >= MONTHLY_VOICE_KB,
  };
}
