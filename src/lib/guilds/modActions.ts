import { ApiError } from "../api";
import { richPreview } from "./rich";
import { REPORT_REASONS, type ReportReason } from "../../../shared/moderation";

/** Pure helpers for the moderation UI (no I/O, no React) so the rules can be unit tested. */

/** Timeout lengths offered in the dialog, in minutes. The server accepts 1 minute to 28 days. */
export const TIMEOUT_CHOICES = [1, 5, 10, 60, 1440, 10080] as const;

/** Reasons a person may pick when reporting. `automod` is reserved for moderators' clients. */
export const REPORT_CHOICES: readonly ReportReason[] = REPORT_REASONS.filter((r) => r !== "automod");

/** Quick reason templates for kick and ban (a moderator can still type anything). */
export const REASON_TEMPLATES = ["spam", "harassment", "rules"] as const;

export const isTimedOut = (until: number | null | undefined, now: number): boolean =>
  typeof until === "number" && until > now;

/** "2d 3h", "1h 05m", "4:07", "0:09": a short countdown that stays readable in every language's digits. */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Which message a failed report deserves (the server answers 409 duplicate, 400 own message, 429 limits). */
export function reportErrorKey(
  e: unknown,
): "guild.mod.report.duplicate" | "guild.mod.report.own" | "guild.mod.report.limit" | null {
  if (!(e instanceof ApiError)) return null;
  if (e.status === 409) return "guild.mod.report.duplicate";
  if (e.status === 400) return "guild.mod.report.own";
  if (e.status === 429) return "guild.mod.report.limit";
  return null;
}

/** A single line of a message for lists: whitespace collapsed, cut at `max` characters (by code point). */
export function snippet(text: string | null, max = 80): string {
  if (text === null) return "";
  const flat = richPreview(text).replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length > max ? chars.slice(0, max).join("") + "..." : flat;
}
