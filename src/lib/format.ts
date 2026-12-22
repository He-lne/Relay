import type { TimeFormat } from "../../shared/types";
import { intlLocale, translate } from "../i18n";

let timeFormat: TimeFormat = "auto";

/** 12-hour, 24-hour, or whatever the device's language uses. */
export function setTimeFormat(format: TimeFormat) {
  timeFormat = format;
}

// ---- Region settings (timeZone, firstDayOfWeek, dateFormat), pushed in by src/lib/theme.ts ----
let zone: string | undefined; // undefined = the device's zone
let firstDay: number | null = null; // 0 = Sunday ... 6 = Saturday; null = no week rule
/** The dateFormat setting as a function of the ISO day ("2026-06-15") — built by the lazy src/lib/themeExtras.ts. */
export type NumericDate = (isoDay: string, withYear: boolean) => string;
let numeric: NumericDate | null = null;

export function setRegion(r: { timeZone: string; firstDay: string; numeric: NumericDate | null }) {
  const nextZone = r.timeZone === "auto" ? undefined : r.timeZone;
  if (nextZone !== zone) {
    zone = nextZone;
    fmtCache.clear();
    dayFmt = null;
  }
  const i = ["sunday", "monday", "", "", "", "", "saturday"].indexOf(r.firstDay);
  firstDay = i < 0 ? null : i;
  numeric = r.numeric;
}
export const getTimeZone = () => zone;

const fmtCache = new Map<string, Intl.DateTimeFormat>();
/** Intl formatters are slow to build, so keep one per language + zone + options. */
export function dtf(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const loc = intlLocale();
  const key = loc + "|" + (zone ?? "") + JSON.stringify(options);
  let f = fmtCache.get(key);
  if (!f) fmtCache.set(key, (f = new Intl.DateTimeFormat(loc, zone ? { ...options, timeZone: zone } : options)));
  return f;
}

/** "2026-06-15" in the chosen zone ("sv-SE" is ISO order everywhere). */
let dayFmt: Intl.DateTimeFormat | null = null;
const isoDay = (ts: number) => (dayFmt ??= new Intl.DateTimeFormat("sv-SE", { timeZone: zone })).format(ts);
/** Days since 1970-01-01 of the calendar day `ts` falls on, in the chosen zone (for comparing days). */
export const dayNumber = (ts: number): number => Math.floor(Date.parse(isoDay(ts)) / 86_400_000);

const numericDate = (ts: number, withYear: boolean): string | null => numeric?.(isoDay(ts), withYear) ?? null;

/** Time of day, optionally with seconds (experimental flag), honouring the 12/24 h and time zone settings. */
export const chatTimeFormat = (seconds = false): Intl.DateTimeFormat =>
  dtf({
    hour: timeFormat === "24h" ? "2-digit" : "numeric",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
    hour12: timeFormat === "auto" ? undefined : timeFormat === "12h",
  });

const timeFmt = () => chatTimeFormat();
const weekdayFmt = () => dtf({ weekday: "short" });
const shortDateFmt = () => dtf({ month: "short", day: "numeric" });
const longDateFmt = () => dtf({ weekday: "long", month: "long", day: "numeric" });
const shortDate = (ts: number) => numericDate(ts, false) ?? shortDateFmt().format(ts);
const daysAgo = (ts: number) => dayNumber(Date.now()) - dayNumber(ts);

export function sameDay(a: number, b: number): boolean {
  return dayNumber(a) === dayNumber(b);
}

export function formatTime(ts: number): string {
  return timeFmt().format(ts);
}

/** Compact timestamp for the conversation list. */
export function formatListTime(ts: number): string {
  const days = daysAgo(ts);
  if (days === 0) return timeFmt().format(ts);
  if (days === 1) return translate("time.yesterday");
  // With a first day of the week chosen, the weekday name is only used inside the current week.
  const sinceWeekStart = firstDay === null ? 6 : (((dayNumber(Date.now()) + 4) % 7) - firstDay + 7) % 7;
  if (days < 7 && days <= sinceWeekStart) return weekdayFmt().format(ts);
  return shortDate(ts);
}

/** "just now", "5 min ago", "yesterday", "3 days ago"... */
export function formatRelative(ts: number): string {
  const diff = (ts - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return translate("time.justNow");
  const rtf = new Intl.RelativeTimeFormat(intlLocale(), { numeric: "auto" });
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86_400) return rtf.format(Math.round(diff / 3600), "hour");
  if (abs < 30 * 86_400) return rtf.format(Math.round(diff / 86_400), "day");
  return shortDate(ts);
}

export function formatDateTime(ts: number): string {
  return `${shortDate(ts)}, ${timeFmt().format(ts)}`;
}

/** Divider label between days in a conversation. */
export function formatDayDivider(ts: number): string {
  const days = daysAgo(ts);
  if (days === 0) return translate("time.today");
  if (days === 1) return translate("time.yesterday");
  return numericDate(ts, true) ?? longDateFmt().format(ts);
}
