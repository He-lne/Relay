import { useEffect, useState } from "react";

/** setTimeout cannot take more than a signed 32-bit number of milliseconds (it fires at once beyond that). */
export const MAX_TIMEOUT = 2 ** 31 - 1;

export interface StatusFields {
  statusText?: string | null;
  statusEmoji?: string | null;
  statusExpiresAt?: number | null;
}

/** The status to show, or null when there is none or it has expired (checked at render time, never written back). */
export function liveStatus(u: StatusFields | null | undefined, now: number): { text: string; emoji: string } | null {
  if (!u) return null;
  if (typeof u.statusExpiresAt === "number" && u.statusExpiresAt <= now) return null;
  const text = u.statusText?.trim() ?? "";
  const emoji = u.statusEmoji ?? "";
  return text || emoji ? { text, emoji } : null;
}

/** The earliest expiry after `now`, or null. */
export function nextExpiry(expiries: readonly (number | null | undefined)[], now: number): number | null {
  let best: number | null = null;
  for (const e of expiries) if (typeof e === "number" && e > now && (best === null || e < best)) best = e;
  return best;
}

/** Calls `onTick` once the nearest expiry has passed, then again for the next, until none is left. Returns a cancel function. */
export function watchExpiry(
  expiries: readonly (number | null | undefined)[],
  onTick: () => void,
  clock: () => number = Date.now,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const arm = () => {
    if (stopped) return;
    const at = nextExpiry(expiries, clock());
    if (at === null) return;
    timer = setTimeout(
      () => {
        if (stopped) return;
        // A capped wait (far-away expiry) wakes early: only report a change that really happened, then re-arm.
        if (clock() >= at) onTick();
        arm();
      },
      Math.min(MAX_TIMEOUT, Math.max(0, at - clock())),
    );
  };
  arm();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** Returns the current time, refreshed when the nearest of these expiries passes so expired statuses disappear on screen. */
export function useStatusClock(expiries: readonly (number | null | undefined)[]): number {
  const [now, setNow] = useState(() => Date.now());
  const key = expiries.filter((e): e is number => typeof e === "number").join(",");
  useEffect(() => {
    setNow(Date.now());
    return watchExpiry(key ? key.split(",").map(Number) : [], () => setNow(Date.now()));
  }, [key]);
  return now;
}

export type ExpiryPreset = "30m" | "1h" | "4h" | "today" | "never";

/** Absolute expiry for a preset: "today" is the next local midnight, "never" is the server maximum (now + 30 days, minus a minute of slack). */
export function presetExpiry(preset: ExpiryPreset, now: number): number {
  const max = now + 30 * 24 * 60 * 60 * 1000 - 60_000;
  switch (preset) {
    case "30m":
      return now + 30 * 60_000;
    case "1h":
      return now + 60 * 60_000;
    case "4h":
      return now + 4 * 60 * 60_000;
    case "today": {
      const d = new Date(now);
      d.setHours(24, 0, 0, 0);
      return Math.min(d.getTime(), max);
    }
    case "never":
      return max;
  }
}
