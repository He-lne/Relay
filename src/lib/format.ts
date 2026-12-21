import type { TimeFormat } from "../../shared/types";
import { intlLocale, translate } from "../i18n";

let timeFormat: TimeFormat = "auto";

/** 12-hour, 24-hour, or whatever the device's language uses. */
export function setTimeFormat(format: TimeFormat) {
  timeFormat = format;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
/** Intl formatters are slow to build, so keep one per language + options. */
function dtf(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const loc = intlLocale();
  const key = loc + JSON.stringify(options);
  let f = fmtCache.get(key);
  if (!f) fmtCache.set(key, (f = new Intl.DateTimeFormat(loc, options)));
  return f;
}

const timeFmt = () =>
  dtf({
    hour: timeFormat === "24h" ? "2-digit" : "numeric",
    minute: "2-digit",
    hour12: timeFormat === "auto" ? undefined : timeFormat === "12h",
  });
const weekdayFmt = () => dtf({ weekday: "short" });
const shortDateFmt = () => dtf({ month: "short", day: "numeric" });
const longDateFmt = () => dtf({ weekday: "long", month: "long", day: "numeric" });

function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function sameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b);
}

export function formatTime(ts: number): string {
  return timeFmt().format(ts);
}

/** Compact timestamp for the conversation list. */
export function formatListTime(ts: number): string {
  const days = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / 86_400_000);
  if (days === 0) return timeFmt().format(ts);
  if (days === 1) return translate("time.yesterday");
  if (days < 7) return weekdayFmt().format(ts);
  return shortDateFmt().format(ts);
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
  return shortDateFmt().format(ts);
}

export function formatDateTime(ts: number): string {
  return `${shortDateFmt().format(ts)}, ${timeFmt().format(ts)}`;
}

/** Divider label between days in a conversation. */
export function formatDayDivider(ts: number): string {
  const days = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / 86_400_000);
  if (days === 0) return translate("time.today");
  if (days === 1) return translate("time.yesterday");
  return longDateFmt().format(ts);
}
