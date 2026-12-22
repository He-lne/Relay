/**
 * Deep links from a notification tap (docs/PHASE9_PLAN.md C7) . The target is ids only and is
 * held in memory until the app is unlocked, so a locked app shows the lock screen first and navigates after unlock.
 * Unknown or forbidden ids fall back to the home view; nothing here reads or trusts anything but UUID-shaped ids.
 */
const ID = /^[0-9a-f-]{36}$/;

export type DeepLink = { kind: "guild"; guildId: string; channelId: string } | { kind: "room"; roomId: string };

export function parseDeepLink(search: string): DeepLink | null {
  const p = new URLSearchParams(search);
  const guild = p.get("guild");
  const channel = p.get("channel");
  const room = p.get("room");
  if (guild && channel && ID.test(guild) && ID.test(channel))
    return { kind: "guild", guildId: guild, channelId: channel };
  if (room && ID.test(room)) return { kind: "room", roomId: room };
  return null;
}

/** A tap that led nowhere (the chat is gone, or I am not in it): the lazy notice in the PWA host says so. */
export const DEEPLINK_MISSING = "relay:deeplink-missing";
let missing = false;
export function reportMissingDeepLink(): void {
  missing = true;
  window.dispatchEvent(new Event(DEEPLINK_MISSING));
}
export function takeMissingDeepLink(): boolean {
  const m = missing;
  missing = false;
  return m;
}

let pending: DeepLink | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const subscribeDeepLink = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const peekDeepLink = (): DeepLink | null => pending;
export function setDeepLink(d: DeepLink | null): void {
  pending = d;
  emit();
}
export function takeDeepLink(): DeepLink | null {
  const d = pending;
  pending = null;
  return d;
}

/** Reads the target out of the address bar (a cold start from a tap) and removes it from the visible URL. */
export function captureFromUrl(href = location.href): void {
  const url = new URL(href);
  const d = parseDeepLink(url.search);
  if (!d) return;
  pending = d;
  for (const k of ["guild", "channel", "room"]) url.searchParams.delete(k);
  history.replaceState(null, "", url.pathname + url.search + url.hash);
  emit();
}

/** Call once at start: cold-start URL plus taps while the app is already open (the worker posts NAVIGATE). */
export function initDeepLinks(): void {
  captureFromUrl();
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent) => {
    const m = e.data as { type?: string; url?: unknown } | null;
    if (m?.type !== "NAVIGATE" || typeof m.url !== "string") return;
    const d = parseDeepLink(new URL(m.url, location.origin).search);
    if (d) setDeepLink(d);
  });
}
