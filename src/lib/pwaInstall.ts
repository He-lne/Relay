/*
 * "Install app" support, split out of pwa.ts. Android and desktop browsers hand us a `beforeinstallprompt` event;
 * iOS Safari has none, so we show Share > Add to Home Screen instructions instead. The banner appears only from the
 * second visit, never when already installed, and a dismissal snoozes it for 30 days.
 */

export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

const VISITS = "relay.install.visits";
const SNOOZE = "relay.install.snoozeUntil";
const SEEN = "relay.install.counted";
const SNOOZE_MS = 30 * 86_400_000;

/** One visit per browser session (a reload does not count). Returns the total. */
export function countVisit(local: KV, session: KV): number {
  const n = Number(local.getItem(VISITS) ?? 0);
  if (session.getItem(SEEN)) return n;
  session.setItem(SEEN, "1");
  local.setItem(VISITS, String(n + 1));
  return n + 1;
}

export const snoozeUntil = (now: number) => now + SNOOZE_MS;

export function isIosSafari(ua: string, touchPoints: number): boolean {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  return ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
}

export function bannerKind(s: {
  visits: number;
  snoozedUntil: number;
  now: number;
  standalone: boolean;
  ios: boolean;
  canPrompt: boolean;
}): "prompt" | "ios" | null {
  if (s.standalone || s.visits < 2 || s.snoozedUntil > s.now) return null;
  if (s.canPrompt) return "prompt";
  return s.ios ? "ios" : null;
}

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferredInstall: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstall = e as InstallPromptEvent;
  emit();
});
window.addEventListener("appinstalled", () => {
  deferredInstall = null;
  emit();
});

import { takeEarlyInstall } from "./pwa";
const early = takeEarlyInstall();
if (early) deferredInstall = early as InstallPromptEvent;

let visits = 0;
try {
  visits = countVisit(localStorage, sessionStorage);
} catch {
  /* storage blocked: no banner */
}

export const canInstall = () => deferredInstall !== null;

export function isInstalled(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export const onInstallChange = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export const iosHint = () => isIosSafari(navigator.userAgent, navigator.maxTouchPoints);

export function currentBanner(): "prompt" | "ios" | null {
  let snoozedUntil = 0;
  try {
    snoozedUntil = Number(localStorage.getItem(SNOOZE) ?? 0);
  } catch {
    return null;
  }
  return bannerKind({
    visits,
    snoozedUntil,
    now: Date.now(),
    standalone: isInstalled(),
    ios: iosHint(),
    canPrompt: canInstall(),
  });
}

export function dismissBanner() {
  try {
    localStorage.setItem(SNOOZE, String(snoozeUntil(Date.now())));
  } catch {
    /* ignore */
  }
  emit();
}

export async function install(): Promise<boolean> {
  if (!deferredInstall) return false;
  await deferredInstall.prompt();
  const { outcome } = await deferredInstall.userChoice;
  deferredInstall = null;
  emit();
  return outcome === "accepted";
}
