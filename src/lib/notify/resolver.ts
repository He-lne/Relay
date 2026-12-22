/**
 * Notification decisions (Phase 7c). Pure: no DOM, no storage, no clock (time is an argument), so every rule is
 * unit tested as a truth table.
 *
 * Precedence for level and the two suppress switches: channel > server > global. "inherit" (or an absent key) falls
 * through to the next scope; the final default is "all" / not suppressed.
 * Mute is also most-specific-wins: a channel that carries its own `muteUntil` decides for itself (an explicit past
 * time unmutes a channel in a muted server); otherwise the server's applies. `muteUntil` is an absolute time in ms;
 * 0 or a past time means not muted. Nothing here deletes or rewrites a stored value.
 * Order of checks: security alert (always shown) > Do Not Disturb > mute > quiet hours > level.
 */

export type Level = "all" | "mentions" | "nothing";
export type Tri = "inherit" | "on" | "off";
export type BadgeStyle = "count" | "dot" | "none";
export type Presence = "online" | "dnd" | "invisible";

/** Values stored at one scope (server or channel). Missing = inherit. */
export interface ScopePrefs {
  level?: Level | "inherit";
  suppressEveryone?: Tri;
  suppressRoles?: Tri;
  muteUntil?: number;
}

export interface QuietHours {
  enabled: boolean;
  /** Minutes after local midnight, 0-1439. */
  start: number;
  end: number;
  /** Weekdays (0 = Sunday) on which a quiet window STARTS. A window crossing midnight belongs to the day it began. */
  days: readonly number[];
  /** "auto" (device zone) or an IANA zone. */
  tz: string;
}

export interface GlobalPrefs extends ScopePrefs {
  quiet: QuietHours;
  /** 0-100. */
  volume: number;
  badge: BadgeStyle;
}

/** What the incoming message pings. */
export interface Pings {
  /** Named me directly. */
  user: boolean;
  /** Named one of my roles. */
  role: boolean;
  everyone: boolean;
}

export interface NotifyInput {
  now: number;
  global: GlobalPrefs;
  server?: ScopePrefs;
  channel?: ScopePrefs;
  presence: Presence;
  pings: Pings;
  /** The server's default level (Guild setting defaultNotifyLevel); used only when the person chose none. */
  serverDefault?: Level;
  /** Security alerts ignore mute, level, quiet hours and Do Not Disturb. */
  security?: boolean;
}

export type Reason =
  "security" | "dnd" | "muted" | "quiet" | "level-nothing" | "level-mentions" | "level-all" | "mention";

export interface Decision {
  /** Show a notification. */
  notify: boolean;
  /** Play the sound (false when silent, or when the volume is 0). */
  sound: boolean;
  /** 0-100. */
  volume: number;
  reason: Reason;
}

const levelOf = (v: ScopePrefs["level"]): Level | null =>
  v === "all" || v === "mentions" || v === "nothing" ? v : null;
const triOf = (v: Tri | undefined): boolean | null => (v === "on" ? true : v === "off" ? false : null);

/**
 * The level that applies here: channel, else server, else global, else the server's own default (set by its managers,
 * for people who chose nothing), else "all". Anything a person chose always beats the server default.
 */
export function effectiveLevel(g: ScopePrefs, s?: ScopePrefs, c?: ScopePrefs, serverDefault?: Level): Level {
  return levelOf(c?.level) ?? levelOf(s?.level) ?? levelOf(g.level) ?? serverDefault ?? "all";
}

function effectiveSuppress(
  key: "suppressEveryone" | "suppressRoles",
  g: ScopePrefs,
  s?: ScopePrefs,
  c?: ScopePrefs,
): boolean {
  return triOf(c?.[key]) ?? triOf(s?.[key]) ?? triOf(g[key]) ?? false;
}

/** Is this place muted at `now`? A scope that has a `muteUntil` of its own (even a past one) decides for itself. */
export function isMuted(now: number, s?: ScopePrefs, c?: ScopePrefs): boolean {
  const own = c && typeof c.muteUntil === "number" ? c : s;
  const until = own?.muteUntil;
  return typeof until === "number" && Number.isFinite(until) && until > now;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** Building an Intl.DateTimeFormat is slow; one per zone is enough (this runs for every incoming message). */
function formatFor(tz: string): Intl.DateTimeFormat {
  const zone = tz && tz !== "auto" ? tz : "";
  let fmt = formats.get(zone);
  if (!fmt) {
    const opts: Intl.DateTimeFormatOptions = { hourCycle: "h23", weekday: "short", hour: "2-digit", minute: "2-digit" };
    try {
      fmt = new Intl.DateTimeFormat("en-US", zone ? { ...opts, timeZone: zone } : opts);
    } catch {
      fmt = new Intl.DateTimeFormat("en-US", opts);
    }
    formats.set(zone, fmt);
  }
  return fmt;
}

function localParts(now: number, tz: string): { minute: number; day: number } {
  const fmt = formatFor(tz);
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(String(p.weekday));
  return { minute: (Number(p.hour) % 24) * 60 + Number(p.minute), day: day < 0 ? 0 : day };
}

/** Is `now` inside the quiet window? Handles windows that cross midnight and any time zone. start == end = never. */
export function inQuietHours(q: QuietHours, now: number): boolean {
  if (!q.enabled || q.start === q.end) return false;
  const { minute, day } = localParts(now, q.tz);
  const crosses = q.start > q.end;
  if (!crosses) return minute >= q.start && minute < q.end && q.days.includes(day);
  if (minute >= q.start) return q.days.includes(day); // evening part: started today
  if (minute < q.end) return q.days.includes((day + 6) % 7); // after midnight: started yesterday
  return false;
}

export function decide(i: NotifyInput): Decision {
  const volume = Math.min(100, Math.max(0, Math.round(i.global.volume)));
  const out = (notify: boolean, reason: Reason): Decision => ({ notify, sound: notify && volume > 0, volume, reason });
  if (i.security) return out(true, "security");
  if (i.presence === "dnd") return out(false, "dnd");
  if (isMuted(i.now, i.server, i.channel)) return out(false, "muted");
  if (inQuietHours(i.global.quiet, i.now)) return out(false, "quiet");
  const level = effectiveLevel(i.global, i.server, i.channel, i.serverDefault);
  if (level === "nothing") return out(false, "level-nothing");
  if (level === "all") return out(true, "level-all");
  const everyone = i.pings.everyone && !effectiveSuppress("suppressEveryone", i.global, i.server, i.channel);
  const role = i.pings.role && !effectiveSuppress("suppressRoles", i.global, i.server, i.channel);
  return i.pings.user || everyone || role ? out(true, "mention") : out(false, "level-mentions");
}

/** Does this message count as a mention for the unread badge, given the suppress switches? */
export function countsAsMention(pings: Pings, g: ScopePrefs, s?: ScopePrefs, c?: ScopePrefs): boolean {
  return (
    pings.user ||
    (pings.everyone && !effectiveSuppress("suppressEveryone", g, s, c)) ||
    (pings.role && !effectiveSuppress("suppressRoles", g, s, c))
  );
}
