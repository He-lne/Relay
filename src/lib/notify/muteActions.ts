import type { Scope } from "../../../shared/settings";
import { settingsStore } from "../settingsStore";

/** "Until I turn it on": the largest value the setting accepts (year 2100). */
export const MUTE_FOREVER = 4102444800000;
export type MuteChoice = 15 | 60 | 480 | 1440 | "forever";

export const muteUntilFor = (choice: MuteChoice, now: number): number =>
  choice === "forever" ? MUTE_FOREVER : now + choice * 60_000;

export type WriteResult = { ok: true } | { ok: false; reason: "too_many" | "invalid" };

/**
 * Writes one notification value at the server or channel layer. A refusal because the settings document is full
 * (the per-scope id cap or the byte cap) comes back as "too_many" so the UI can say so.
 */
export function writeNotify(scope: "userServer" | "userChannel", id: string, key: string, value: unknown): WriteResult {
  const r = settingsStore().set(scope as Scope, key, value, id);
  if (r.ok) return r;
  return { ok: false, reason: r.reason === "blob_too_large" ? "too_many" : "invalid" };
}

export const mute = (scope: "userServer" | "userChannel", id: string, choice: MuteChoice, now = Date.now()) =>
  writeNotify(scope, id, "notifyMuteUntil", muteUntilFor(choice, now));

/** Unmuting overwrites with a time in the past (1), never deletes, so a sync merge cannot bring the old mute back. */
export const unmute = (scope: "userServer" | "userChannel", id: string) => writeNotify(scope, id, "notifyMuteUntil", 1);
