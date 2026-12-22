/*
 * App updates. A new service worker installs in the background and waits; this module tells the UI (a toast, a banner
 * after 7 days, or a blocking screen when the server sets minBuild), and only activates it when the person agrees.
 * It never reloads on its own, defers while a call is running, and refuses to reload twice within 10 seconds.
 * Loaded lazily (not part of the initial JS).
 */
import { guildVoiceActive, onGuildVoiceChange } from "./liveActivity";

declare const __BUILD_ID__: string | undefined;
export const runningBuild = (): string => (typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev");

export interface UpdateState {
  status: "idle" | "ready" | "required";
  /** Ignored for 7 days: shown as a banner instead of a toast. */
  escalated: boolean;
  /** The person tapped Update during a call; it will apply when the call ends. */
  deferred: boolean;
}
interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}
export interface SwUpdateDeps {
  reg: ServiceWorkerRegistration;
  container: ServiceWorkerContainer;
  build: string;
  now: () => number;
  local: KV;
  session: KV;
  fetchVersion: () => Promise<Record<string, unknown> | null>;
  reload: () => void;
  inCall: () => boolean;
  onCallEnd: (cb: () => void) => () => void;
}

const SINCE = "relay.update.since";
const RELOADED = "relay.update.reloadedAt";
const ESCALATE_MS = 7 * 86_400_000;
const CHECK_MS = 30 * 60_000;
const LOOP_GUARD_MS = 10_000;
const CHECKED = "relay.update.checkedAt";

/** Build stamps are sortable digits (YYYYMMDDHHmm); anything else (dev, empty) never counts as older. */
export function isOlderBuild(mine: string, min: unknown): boolean {
  return typeof min === "string" && /^\d+$/.test(min) && /^\d+$/.test(mine) && mine < min;
}

export function createSwUpdate(d: SwUpdateDeps) {
  let state: UpdateState = { status: "idle", escalated: false, deferred: false };
  const listeners = new Set<() => void>();
  let lastCheck = 0;
  let required = false;
  let applying = false;
  let stopCallWatch: (() => void) | null = null;

  const set = (next: Partial<UpdateState>) => {
    const merged = { ...state, ...next };
    if (merged.status === state.status && merged.escalated === state.escalated && merged.deferred === state.deferred)
      return;
    state = merged;
    listeners.forEach((l) => l());
  };

  const reloadOnce = () => {
    const at = Number(d.session.getItem(RELOADED) ?? 0);
    if (at && d.now() - at < LOOP_GUARD_MS) return; // never a reload loop
    d.session.setItem(RELOADED, String(d.now()));
    d.reload();
  };

  /** Re-reads the registration and escalation clock. */
  function refresh() {
    const waiting = d.reg.waiting && d.container.controller ? d.reg.waiting : null;
    if (!waiting && !required) {
      d.local.removeItem(SINCE);
      set({ status: "idle", escalated: false });
      return;
    }
    let since = Number(d.local.getItem(SINCE) ?? 0);
    if (!since) {
      since = d.now();
      d.local.setItem(SINCE, String(since));
    }
    set({ status: required ? "required" : "ready", escalated: d.now() - since >= ESCALATE_MS });
  }

  function doApply() {
    const waiting = d.reg.waiting;
    if (!waiting) return reloadOnce();
    applying = true;
    waiting.postMessage({ type: "SKIP_WAITING" });
  }

  function apply() {
    if (d.inCall()) {
      set({ deferred: true });
      stopCallWatch?.();
      stopCallWatch = d.onCallEnd(() => {
        if (d.inCall()) return;
        stopCallWatch?.();
        stopCallWatch = null;
        set({ deferred: false });
        doApply();
      });
      return;
    }
    doApply();
  }

  d.container.addEventListener("controllerchange", () => {
    if (applying) {
      applying = false;
      reloadOnce();
    }
  });
  d.reg.addEventListener("updatefound", () => {
    const w = d.reg.installing;
    w?.addEventListener("statechange", () => {
      if (w.state === "installed") refresh();
    });
    refresh();
  });

  async function check(force = false) {
    if (!force && lastCheck && d.now() - lastCheck < CHECK_MS) return;
    lastCheck = d.now();
    await d.reg.update().catch(() => {});
    const v = await d.fetchVersion().catch(() => null);
    d.local.setItem(CHECKED, String(d.now()));
    if (v?.kill === true) {
      d.reg.active?.postMessage({ type: "KILL" });
      reloadOnce();
      return;
    }
    required = isOlderBuild(d.build, v?.minBuild);
    refresh();
  }

  refresh();
  return {
    getState: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    refresh,
    apply,
    check,
  };
}

export type SwUpdate = ReturnType<typeof createSwUpdate>;
let instance: SwUpdate | null = null;
const IDLE: UpdateState = { status: "idle", escalated: false, deferred: false };
const anyListeners = new Set<() => void>();
/** For useSyncExternalStore: works before the registration exists (idle) and after. */
export const subscribeUpdate = (fn: () => void) => {
  anyListeners.add(fn);
  return () => void anyListeners.delete(fn);
};
export const updateSnapshot = (): UpdateState => instance?.getState() ?? IDLE;
export const applyUpdate = () => instance?.apply();
/** "Check for updates" in About: always checks now, and says when it last did. */
export const checkNow = async (): Promise<void> => void (await instance?.check(true));
export const lastCheckedAt = (): number | null => Number(localStorage.getItem(CHECKED)) || null;

/** Wires the real browser: checks every 30 minutes while visible, and again when the tab becomes visible. */
export function initSwUpdate(reg: ServiceWorkerRegistration): SwUpdate {
  if (instance) return instance;
  instance = createSwUpdate({
    reg,
    container: navigator.serviceWorker,
    build: runningBuild(),
    now: Date.now,
    local: localStorage,
    session: sessionStorage,
    fetchVersion: async () => {
      const res = await fetch("/version.json", { cache: "no-store" });
      if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return null;
      return (await res.json()) as Record<string, unknown>;
    },
    reload: () => location.reload(),
    inCall: () => inCallNow() || guildVoiceActive(),
    onCallEnd: (cb) => {
      let off: (() => void) | null = null;
      void import("./calls").then((m) => (off = m.calls.subscribe(cb)));
      const offVoice = onGuildVoiceChange(cb);
      return () => {
        off?.();
        offVoice();
      };
    },
  });
  watchCalls();
  const u = instance;
  u.subscribe(() => anyListeners.forEach((l) => l()));
  anyListeners.forEach((l) => l());
  const onVisible = () => {
    if (!document.hidden) void u.check();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.setInterval(onVisible, CHECK_MS);
  void u.check(true);
  return u;
}

let callPhase = "idle";
function watchCalls() {
  void import("./calls").then((m) => {
    const sync = () => (callPhase = m.calls.getState().phase);
    sync();
    m.calls.subscribe(sync);
  });
}
function inCallNow() {
  return callPhase !== "idle" && callPhase !== "ended";
}
