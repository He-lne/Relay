import { settingsStore } from "../settingsStore";
import { globalFrom } from "./prefs";
import { inQuietHours } from "./resolver";

/**
 * Account-wide rules for chats outside servers (loaded on demand so the main bundle stays small): level "nothing" and
 * quiet hours silence them, and the notification volume applies. Security alerts (`important`) always pass.
 */
export function dmGate(important: boolean, now = Date.now()): { silent: boolean; volume: number } {
  const g = globalFrom((k) => settingsStore().resolved()[k]?.value);
  const silent = !important && (g.level === "nothing" || inQuietHours(g.quiet, now));
  return { silent, volume: g.volume };
}
