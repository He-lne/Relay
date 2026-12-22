import { scriptUrl } from "./trustedTypes";
import { api, ApiError } from "./api";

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

function urlBase64ToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export type PushStatus = "unsupported" | "unconfigured" | "denied" | "off" | "on";

export async function pushStatus(): Promise<PushStatus> {
  if (!("PushManager" in window) || !("Notification" in window)) return "unsupported";
  const reg = await registerServiceWorker();
  if (!reg) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const sub = await reg.pushManager.getSubscription();
  if (sub) return "on";
  const { key } = await api.pushKey().catch(() => ({ key: null }));
  return key ? "off" : "unconfigured";
}

export async function enablePush(): Promise<PushStatus> {
  const reg = await registerServiceWorker();
  if (!reg || !("PushManager" in window)) return "unsupported";
  const { key } = await api.pushKey();
  if (!key) return "unconfigured";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "denied";
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(key) });
  try {
    await api.pushSubscribe(sub.toJSON());
  } catch (err) {
    await sub.unsubscribe().catch(() => {});
    throw err instanceof ApiError ? err : new Error("Couldn't turn on push notifications.");
  }
  return "on";
}

export async function disablePush(): Promise<PushStatus> {
  const reg = await registerServiceWorker();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await api.pushUnsubscribe(sub.endpoint).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  return "off";
}
