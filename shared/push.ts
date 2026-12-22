/**
 * Web Push constants, the payload and the per-server push preferences (Phase 9, docs/PHASE9_PLAN.md 9.4 to 9.6).
 * The payload is ids and one flag, nothing else: no text, no names. It is encrypted (RFC 8291) before it leaves us.
 */

/** Max sends per message (R1: subrequests count; CPU is the real limit, see worker/__tests__/webpushCrypto.test.ts). */
export const PUSH_FANOUT_CAP = 25;
export const PUSH_IN_FLIGHT = 6;
export const PUSH_TIMEOUT_MS = 3000;
/** At most one push per (recipient, channel) in this window (R6). */
export const PUSH_COALESCE_MS = 30_000;
export const PUSH_TTL_SECONDS = 3600;
/** Site-wide sends a day, then mentions only (R12). */
export const PUSH_DAILY_SOFT_CAP = 3000;
/** Servers with more members than this default to mentions-only push. */
export const PUSH_BIG_SERVER = 25;
/** The plaintext record is padded to a multiple of this many bytes. */
export const PUSH_PAD = 128;
export const PUSH_MAX_DEVICES = 10;
export const PUSH_MAX_CHANNEL_OVERRIDES = 20;
export const PUSH_PREFS_MAX_BYTES = 2048;
export const PUSH_LABEL_MAX = 40;
/** Unseen devices are removed after this many days (R15). */
export const PUSH_STALE_DAYS = 45;
export const PUSH_FAIL_LIMIT = 5;

export type PushKind = "m" | "mention" | "dm";
export interface PushPayload {
  v: 1;
  k: PushKind;
  /** Guild id; absent for direct and group chats. */
  g?: string;
  /** Channel id (servers) or room id (direct and group chats). */
  c: string;
  /** Count in this push (always 1; the service worker keeps the badge). */
  n: 1;
}

const ID_RE = /^[0-9a-f-]{36}$/;

export function isPushPayload(v: unknown): v is PushPayload {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== "v" && k !== "k" && k !== "g" && k !== "c" && k !== "n") return false;
  return (
    o.v === 1 &&
    (o.k === "m" || o.k === "mention" || o.k === "dm") &&
    (o.g === undefined || (typeof o.g === "string" && ID_RE.test(o.g))) &&
    typeof o.c === "string" &&
    ID_RE.test(o.c) &&
    o.n === 1
  );
}

export const encodePushPayload = (p: PushPayload): Uint8Array => new TextEncoder().encode(JSON.stringify(p));

/** Bytes of the plaintext record for `n` bytes of data: data + 1 delimiter byte, rounded up to a multiple of 128. */
export const paddedLength = (n: number, multiple = PUSH_PAD): number => Math.ceil((n + 1) / multiple) * multiple;

let topics = new Map<string, string>();
/** The `Topic` header: 22 URL-safe characters from a hash of the channel id (the push service never sees the id). */
export async function pushTopic(channelId: string): Promise<string> {
  const hit = topics.get(channelId);
  if (hit) return hit;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("topic:" + channelId)));
  let s = "";
  for (const b of digest.slice(0, 17)) s += String.fromCharCode(b);
  const out = btoa(s).replace(/\+/g, "-").replace(/\//g, "_").slice(0, 22);
  if (topics.size > 500) topics = new Map();
  topics.set(channelId, out);
  return out;
}

export type PushLevel = "all" | "mentions" | "nothing";
const LEVELS: readonly string[] = ["all", "mentions", "nothing"];
export interface PushPrefs {
  level: PushLevel;
  /** Epoch ms until which the whole server is muted (0 = not muted). Mentions still get through unless level is nothing. */
  mutedUntil: number;
  /** Epoch ms until which Do Not Disturb holds (0 = off). Nothing is pushed. */
  dndUntil: number;
  channels: { channelId: string; level: PushLevel; mutedUntil: number }[];
  /** "Suppress @everyone and @here" / "Suppress role mentions": such a ping is then a plain message for this person. */
  suppressEveryone?: boolean;
  suppressRoles?: boolean;
}
export const DEFAULT_PUSH_PREFS: PushPrefs = { level: "all", mutedUntil: 0, dndUntil: 0, channels: [] };

const timeOk = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 8.64e15;

function onlyKeys(o: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(o).every((k) => allowed.includes(k));
}

/** Strict parse: unknown fields, wrong types, more than 20 overrides or more than 1 KB give null. */
export function parsePushPrefs(v: unknown): PushPrefs | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (!onlyKeys(o, ["level", "mutedUntil", "dndUntil", "channels", "suppressEveryone", "suppressRoles"])) return null;
  if (o.suppressEveryone !== undefined && typeof o.suppressEveryone !== "boolean") return null;
  if (o.suppressRoles !== undefined && typeof o.suppressRoles !== "boolean") return null;
  if (typeof o.level !== "string" || !LEVELS.includes(o.level)) return null;
  const mutedUntil = o.mutedUntil ?? 0;
  const dndUntil = o.dndUntil ?? 0;
  if (!timeOk(mutedUntil) || !timeOk(dndUntil)) return null;
  const list = o.channels ?? [];
  if (!Array.isArray(list) || list.length > PUSH_MAX_CHANNEL_OVERRIDES) return null;
  const seen = new Set<string>();
  const channels: PushPrefs["channels"] = [];
  for (const c of list) {
    if (!c || typeof c !== "object" || Array.isArray(c)) return null;
    const e = c as Record<string, unknown>;
    if (!onlyKeys(e, ["channelId", "level", "mutedUntil"])) return null;
    if (typeof e.channelId !== "string" || !ID_RE.test(e.channelId) || seen.has(e.channelId)) return null;
    if (typeof e.level !== "string" || !LEVELS.includes(e.level)) return null;
    const m = e.mutedUntil ?? 0;
    if (!timeOk(m)) return null;
    seen.add(e.channelId);
    channels.push({ channelId: e.channelId, level: e.level as PushLevel, mutedUntil: m });
  }
  const out: PushPrefs = { level: o.level as PushLevel, mutedUntil, dndUntil, channels };
  if (o.suppressEveryone === true) out.suppressEveryone = true;
  if (o.suppressRoles === true) out.suppressRoles = true;
  if (JSON.stringify(out).length > PUSH_PREFS_MAX_BYTES) return null;
  return out;
}

/**
 * Would a post in `channelId` push to someone with these prefs? `mentioned` is the mention flag for them,
 * `bigServer` makes the default (no row saved) mentions-only.
 */
export function wantsPush(
  prefs: PushPrefs | null,
  channelId: string,
  mentioned: boolean,
  now: number,
  bigServer: boolean,
): boolean {
  const p = prefs ?? { ...DEFAULT_PUSH_PREFS, level: bigServer ? ("mentions" as const) : ("all" as const) };
  if (p.dndUntil > now) return false;
  const ch = p.channels.find((c) => c.channelId === channelId);
  const level = ch ? ch.level : p.level;
  if (level === "nothing") return false;
  const muted = (ch ? ch.mutedUntil : 0) > now || p.mutedUntil > now;
  if (muted || level === "mentions") return mentioned;
  return true;
}
