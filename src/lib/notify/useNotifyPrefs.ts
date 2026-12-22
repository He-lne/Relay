import { useSyncExternalStore } from "react";
import { settingsStore } from "../settingsStore";
import type { BadgeStyle } from "./resolver";

/** Re-renders when any setting changes. */
export const useSettingsSnapshot = () => {
  const s = settingsStore();
  return useSyncExternalStore(s.subscribe, s.getSnapshot);
};

/** The unread badge style (count, dot or none). */
export function useBadgeStyle(): BadgeStyle {
  const s = settingsStore();
  const v = useSyncExternalStore(s.subscribe, () => s.getSnapshot().doc.user.notifyBadge);
  return v === "dot" || v === "none" ? v : "count";
}

/** Time zones the browser knows (empty on old engines; the field then accepts any valid name). */
export const knownTimeZones = (): string[] => {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
};
