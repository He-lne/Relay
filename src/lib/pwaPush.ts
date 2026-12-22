import { PUSH_MAX_CHANNEL_OVERRIDES, PUSH_LABEL_MAX, type PushLevel, type PushPrefs } from "../../shared/push";
import type { Values } from "../../shared/settings";
import { api, request } from "./api";
import { registerServiceWorker } from "./pwa";
import { settingsStore } from "./settingsStore";

/*
 * Web Push client (docs/PHASE9_PLAN.md C5, API in section 7). Lazy: nothing here loads until Settings or a server opens.
 * Rules: the browser permission is asked only from a button (the caller shows the explainer first); the subscription is
 * kept healthy only while the `pushEnabled` setting is on; per-server prefs are mirrored to the server (it cannot read
 * the settings blob) debounced 2 s and only when they changed.
 */

export type PushStatus = "unsupported" | "unconfigured" | "denied" | "off" | "on";

const REFRESHED_KEY = "relay.push.refreshedAt";
const DAY = 24 * 3600_000;
const FOREVER = 4102444800000;

export const pushEnabledSetting = (): boolean => settingsStore().resolved().pushEnabled?.value === true;
const setPushEnabled = (on: boolean) => void settingsStore().set("device", "pushEnabled", on);

function keyBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
const toB64url = (b: ArrayBuffer | null): string =>
  b
    ? btoa(String.fromCharCode(...new Uint8Array(b)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "")
    : "";

/** The server's id for a device: the first 16 bytes of SHA-256(endpoint), base64url (see GET /api/push/devices). */
export async function deviceIdOf(endpoint: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return toB64url(d.slice(0, 16));
}

/** A readable name for this browser, at most 40 characters ("Chrome on Linux"). */
export function deviceLabel(ua = navigator.userAgent): string {
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  const os = /Android/.test(ua)
    ? "Android"
    : /iPhone|iPad/.test(ua)
      ? "iOS"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return (os ? `${browser} on ${os}` : browser).slice(0, PUSH_LABEL_MAX);
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await registerServiceWorker();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export async function pushStatus(): Promise<PushStatus> {
  if (!("PushManager" in window) || !("Notification" in window)) return "unsupported";
  const reg = await registerServiceWorker();
  if (!reg) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (await reg.pushManager.getSubscription()) return "on";
  const { key } = await api.pushKey().catch(() => ({ key: null }));
  return key ? "off" : "unconfigured";
}

async function sendSubscription(sub: PushSubscription): Promise<void> {
  await request("/api/push/subscribe", { method: "POST", body: { ...sub.toJSON(), label: deviceLabel() } });
  localStorage.setItem(REFRESHED_KEY, String(Date.now()));
}

/** Call only from a button press: this is where the browser asks for permission. */
export async function enablePush(): Promise<PushStatus> {
  const reg = await registerServiceWorker();
  if (!reg || !("PushManager" in window)) return "unsupported";
  const { key } = await api.pushKey();
  if (!key) return "unconfigured";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "denied";
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  try {
    await sendSubscription(sub);
  } catch (err) {
    await sub.unsubscribe().catch(() => {});
    throw err instanceof Error ? err : new Error("Couldn't turn on push notifications.");
  }
  setPushEnabled(true);
  return "on";
}

export async function disablePushHere(): Promise<PushStatus> {
  const sub = await currentSubscription();
  if (sub) {
    await api.pushUnsubscribe(sub.endpoint).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  setPushEnabled(false);
  return "off";
}

/**
 * Keeps this device's subscription healthy, never asks for permission: re-subscribes when the server's key changed,
 * refreshes the server's "last seen" once a day, and re-registers a device the server forgot.
 */
export async function maintainPush(now = Date.now()): Promise<"skipped" | "ok" | "resubscribed" | "refreshed"> {
  if (!pushEnabledSetting() || !("Notification" in window) || Notification.permission !== "granted") return "skipped";
  const reg = await registerServiceWorker();
  const sub = await reg?.pushManager.getSubscription();
  if (!reg || !sub) return "skipped";
  const { key } = await api.pushKey().catch(() => ({ key: null }));
  if (!key) return "skipped";
  if (toB64url(sub.options.applicationServerKey) !== key) {
    await sub.unsubscribe().catch(() => {});
    const next = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    await sendSubscription(next);
    return "resubscribed";
  }
  if (now - Number(localStorage.getItem(REFRESHED_KEY) ?? 0) < DAY) return "ok";
  const r = await request<{ ok: true; refreshed: boolean }>("/api/push/refresh", {
    method: "POST",
    body: { endpoint: sub.endpoint },
  }).catch((e: { status?: number }) => (e.status === 404 ? null : Promise.reject(e)));
  if (!r)
    await sendSubscription(sub); // the server dropped this device: register it again
  else localStorage.setItem(REFRESHED_KEY, String(now));
  return "refreshed";
}

export interface PushDevice {
  id: string;
  label: string | null;
  service: string;
  createdAt: number;
  lastSeen: number;
}

export async function listDevices(): Promise<{ devices: PushDevice[]; thisId: string | null }> {
  const [{ devices }, sub] = await Promise.all([
    request<{ devices: PushDevice[] }>("/api/push/devices"),
    currentSubscription().catch(() => null),
  ]);
  return { devices, thisId: sub ? await deviceIdOf(sub.endpoint) : null };
}

/** Removing this very device also drops the browser subscription. */
export async function removeDevice(id: string): Promise<void> {
  await request(`/api/push/devices/${encodeURIComponent(id)}`, { method: "DELETE" });
  const sub = await currentSubscription().catch(() => null);
  if (sub && (await deviceIdOf(sub.endpoint)) === id) {
    await sub.unsubscribe().catch(() => {});
    setPushEnabled(false);
  }
}

// ---------- per-server prefs mirror ----------

export interface MirrorInput {
  now: number;
  presence?: string;
  /** Account-wide values (notifyLevel). */
  user: Values;
  server?: Values;
  channels: { id: string; values?: Values }[];
}

const levelOf = (v: unknown): PushLevel | null => (v === "all" || v === "mentions" || v === "nothing" ? v : null);
const activeMute = (v: unknown, now: number): number => (typeof v === "number" && v > now ? v : 0);

/** The server's push prefs from the person's notify settings (channel > server > account, like the resolver). */
export function computePushPrefs(i: MirrorInput): PushPrefs {
  const serverLevel = levelOf(i.server?.notifyLevel) ?? levelOf(i.user.notifyLevel) ?? "all";
  const channels: PushPrefs["channels"] = [];
  for (const c of i.channels) {
    if (!c.values) continue;
    const lvl = levelOf(c.values.notifyLevel);
    const muted = activeMute(c.values.notifyMuteUntil, i.now);
    // An explicit past mute time is an unmute: it only matters when the whole server is muted.
    const unmuted = typeof c.values.notifyMuteUntil === "number" && c.values.notifyMuteUntil <= i.now;
    if (!lvl && !muted && !unmuted) continue;
    channels.push({ channelId: c.id, level: lvl ?? serverLevel, mutedUntil: muted });
  }
  // Same precedence as the resolver (server over account; "inherit" or absent falls through).
  const tri = (key: string): boolean => {
    for (const v of [i.server?.[key], i.user[key]]) if (v === "on" || v === "off") return v === "on";
    return false;
  };
  const out: PushPrefs = {
    level: serverLevel,
    mutedUntil: activeMute(i.server?.notifyMuteUntil, i.now),
    dndUntil: i.presence === "dnd" ? FOREVER : 0,
    channels: channels.slice(0, PUSH_MAX_CHANNEL_OVERRIDES),
  };
  if (tri("notifySuppressEveryone")) out.suppressEveryone = true;
  if (tri("notifySuppressRoles")) out.suppressRoles = true;
  return out;
}

export interface MirrorDeps {
  compute(guildId: string): PushPrefs | null;
  put(guildId: string, prefs: PushPrefs): Promise<void>;
  enabled(): boolean;
  last: Map<string, string>;
  delay?: number;
}

/** Debounced (2 s), sends only changed prefs, one PUT per burst per server. */
export function createMirror(d: MirrorDeps) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const run = async (guildId: string) => {
    timers.delete(guildId);
    if (!d.enabled()) return;
    const prefs = d.compute(guildId);
    if (!prefs) return;
    const json = JSON.stringify(prefs);
    if (d.last.get(guildId) === json) return;
    await d.put(guildId, prefs);
    d.last.set(guildId, json);
  };
  return {
    schedule(guildId: string) {
      clearTimeout(timers.get(guildId));
      timers.set(
        guildId,
        setTimeout(() => void run(guildId).catch(() => {}), d.delay ?? 2000),
      );
    },
    stop() {
      timers.forEach(clearTimeout);
      timers.clear();
    },
  };
}

let started = false;
let presence: string | undefined;
let schedule: ((g: string) => void) | null = null;
const LAST_KEY = "relay.push.prefsSent";

/** Called by the servers area: mirrors prefs for the open server when it opens and whenever settings change. */
export async function startPrefsMirror(presenceNow?: string): Promise<void> {
  presence = presenceNow;
  if (started) return schedule?.("");
  started = true;
  const { guildHooks, guildSnapshot } = await import("./guilds/guildStore");
  let stored: Record<string, string> = {};
  try {
    stored = JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}");
  } catch {
    // start fresh
  }
  const last = new Map(Object.entries(stored));
  const mirror = createMirror({
    last,
    enabled: () => pushEnabledSetting() && "Notification" in window && Notification.permission === "granted",
    compute: (guildId) => {
      const s = guildSnapshot();
      if (s.activeGuild !== guildId || !s.structure) return null;
      const snap = settingsStore().getSnapshot().doc;
      return computePushPrefs({
        now: Date.now(),
        presence,
        user: snap.user,
        server: snap.userServer[guildId],
        channels: s.structure.channels.map((c) => ({ id: c.id, values: snap.userChannel[c.id] })),
      });
    },
    put: async (guildId, prefs) => {
      await request(`/api/guilds/${guildId}/push-prefs`, { method: "PUT", body: prefs });
      last.set(guildId, JSON.stringify(prefs));
      localStorage.setItem(LAST_KEY, JSON.stringify(Object.fromEntries(last)));
    },
  });
  schedule = (g) => {
    const id = g || guildSnapshot().activeGuild;
    if (id) mirror.schedule(id);
  };
  guildHooks.open.add((g) => mirror.schedule(g));
  settingsStore().subscribe(() => schedule?.(""));
  schedule("");
}
