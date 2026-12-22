import { scriptUrl } from "./trustedTypes";
import { api } from "./api";

// Subscribe, status, device list and prefs live in pwaPush.ts (lazy). Only sign-out needs this in the main bundle.

/*
 * Installable app (PWA) + push notifications (install UI: pwaInstall.ts, updates: swUpdate.ts).
 * The service worker (public/sw.js) shows notifications when the app is closed and
 * opens the right chat when one is tapped. Pushes carry no message content.
 */

// Chromium fires beforeinstallprompt once, early. Keep it until the lazy install module has loaded and taken it.
let earlyInstall: Event | null = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  earlyInstall = e;
});
export const takeEarlyInstall = () => {
  const e = earlyInstall;
  earlyInstall = null;
  return e;
};

let registration: Promise<ServiceWorkerRegistration | null> | null = null;

export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  registration ??= (async () => {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return null;
    try {
      const reg = await navigator.serviceWorker.register(scriptUrl("/sw.js"), { scope: "/" });
      // Lazy: update checks/toast state and install-prompt capture stay out of the initial bundle.
      void import("./swUpdate").then((m) => m.initSwUpdate(reg));
      void import("./pwaInstall");
      return reg;
    } catch {
      return null;
    }
  })();
  return registration;
}

export async function disablePush(): Promise<"off"> {
  const reg = await registerServiceWorker();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await api.pushUnsubscribe(sub.endpoint).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  return "off";
}
