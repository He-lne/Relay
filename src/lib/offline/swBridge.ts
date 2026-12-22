import { translateDynamic } from "../../i18n/core";
import { globalFrom } from "../notify/prefs";
import { settingsStore } from "../settingsStore";
import { idb } from "./db";
import { publishUserId } from "./sync";

/**
 * What the service worker needs to show a push without any user data (docs/PHASE9_PLAN.md C6): generic text in the
 * current language, non-secret quiet hours and the badge switch. Plain values in IndexedDB `kv`; no message, name or key.
 */
export interface SwStrings {
  title: string;
  message: string;
  mention: string;
}

export const swStrings = (): SwStrings => ({
  title: "Relay",
  message: translateDynamic("pwa.push.message"),
  mention: translateDynamic("pwa.push.mention"),
});

export async function publishSwState(userId: string): Promise<void> {
  const get = (k: string) => settingsStore().resolved()[k]?.value;
  const g = globalFrom(get);
  await publishUserId(userId);
  await idb().put("kv", [
    { k: "strings", ...swStrings() },
    { k: "quiet", ...g.quiet },
    { k: "prefs", appBadge: get("appBadge") !== false },
  ]);
}

/** Keep the worker's copy current while the app runs. Returns a stop function. */
export function keepSwState(userId: string): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const push = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void publishSwState(userId).catch(() => {}), 1000);
  };
  push();
  const off = settingsStore().subscribe(push);
  const onVis = () => {
    if (document.visibilityState === "visible") {
      push();
      // The running app shows the true unread total itself: restart the worker's count from zero.
      void idb()
        .put("kv", [{ k: "badge", n: 0 }])
        .catch(() => {});
    }
  };
  document.addEventListener("visibilitychange", onVis);
  return () => {
    clearTimeout(timer);
    off();
    document.removeEventListener("visibilitychange", onVis);
  };
}
