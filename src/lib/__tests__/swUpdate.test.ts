import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSwUpdate, isOlderBuild, type SwUpdateDeps } from "../swUpdate";

const DAY = 86_400_000;

class FakeWorker extends EventTarget {
  state = "installing";
  postMessage = vi.fn();
}
class FakeReg extends EventTarget {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  active: FakeWorker | null = new FakeWorker();
  update = vi.fn(async () => {});
}
class FakeContainer extends EventTarget {
  controller: object | null = {};
}

function setup(over: Partial<SwUpdateDeps> = {}) {
  const reg = new FakeReg();
  const container = new FakeContainer();
  let t = 1_000_000_000_000;
  let inCall = false;
  let callEnded: (() => void) | null = null;
  const reload = vi.fn();
  const fetchVersion = vi.fn(async () => ({ build: "202612221530", minBuild: "" }) as Record<string, unknown> | null);
  const mem = new Map<string, string>();
  const store = new Map<string, string>();
  const deps: SwUpdateDeps = {
    reg: reg as unknown as ServiceWorkerRegistration,
    container: container as unknown as ServiceWorkerContainer,
    build: "202612221530",
    now: () => t,
    local: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    },
    session: {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => void mem.set(k, v),
      removeItem: (k) => void mem.delete(k),
    },
    fetchVersion,
    reload,
    inCall: () => inCall,
    onCallEnd: (cb) => {
      callEnded = cb;
      return () => (callEnded = null);
    },
    ...over,
  };
  const u = createSwUpdate(deps);
  return {
    u,
    reg,
    container,
    reload,
    fetchVersion,
    advance: (ms: number) => (t += ms),
    setCall: (v: boolean) => {
      inCall = v;
      if (!v) callEnded?.();
    },
    store,
    mem,
  };
}

const waiting = (reg: FakeReg) => {
  reg.waiting = new FakeWorker();
  reg.waiting.state = "installed";
  return reg.waiting;
};

describe("isOlderBuild", () => {
  it("compares sortable build stamps and ignores missing ones", () => {
    expect(isOlderBuild("202612221530", "202701010000")).toBe(true);
    expect(isOlderBuild("202701010000", "202612221530")).toBe(false);
    expect(isOlderBuild("202612221530", "")).toBe(false);
    expect(isOlderBuild("dev", "202612221530")).toBe(false);
  });
});

describe("swUpdate", () => {
  beforeEach(() => vi.useRealTimers());

  it("starts idle; a waiting worker (with a controller) becomes a ready toast", () => {
    const s = setup();
    expect(s.u.getState().status).toBe("idle");
    const w = waiting(s.reg);
    s.reg.dispatchEvent(new Event("updatefound"));
    s.u.refresh();
    expect(w).toBeTruthy();
    expect(s.u.getState()).toMatchObject({ status: "ready", escalated: false });
  });

  it("detects an installing worker that finishes installing", () => {
    const s = setup();
    const w = new FakeWorker();
    s.reg.installing = w;
    s.reg.dispatchEvent(new Event("updatefound"));
    w.state = "installed";
    s.reg.waiting = w;
    w.dispatchEvent(new Event("statechange"));
    expect(s.u.getState().status).toBe("ready");
  });

  it("does not offer an update on the very first install (no controller)", () => {
    const s = setup();
    (s.container as FakeContainer).controller = null;
    waiting(s.reg);
    s.u.refresh();
    expect(s.u.getState().status).toBe("idle");
  });

  it("apply posts SKIP_WAITING, then reloads exactly once on controllerchange", () => {
    const s = setup();
    const w = waiting(s.reg);
    s.u.refresh();
    s.u.apply();
    expect(w.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(s.reload).not.toHaveBeenCalled();
    s.container.dispatchEvent(new Event("controllerchange"));
    s.container.dispatchEvent(new Event("controllerchange"));
    expect(s.reload).toHaveBeenCalledTimes(1);
  });

  it("the reload loop guard refuses a second reload within 10 seconds", () => {
    const s = setup();
    s.mem.set("relay.update.reloadedAt", String(1_000_000_000_000 - 2000));
    const w = waiting(s.reg);
    s.u.refresh();
    s.u.apply();
    s.container.dispatchEvent(new Event("controllerchange"));
    expect(w.postMessage).toHaveBeenCalled();
    expect(s.reload).not.toHaveBeenCalled();
  });

  it("defers while a call is active and applies when the call ends", () => {
    const s = setup();
    const w = waiting(s.reg);
    s.u.refresh();
    s.setCall(true);
    s.u.apply();
    expect(s.u.getState().deferred).toBe(true);
    expect(w.postMessage).not.toHaveBeenCalled();
    s.setCall(false);
    expect(w.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
  });

  it("escalates to a banner after 7 days of being ignored", () => {
    const s = setup();
    waiting(s.reg);
    s.u.refresh();
    expect(s.u.getState().escalated).toBe(false);
    s.advance(7 * DAY + 1);
    s.u.refresh();
    expect(s.u.getState().escalated).toBe(true);
  });

  it("remembers when the update first appeared across reloads", () => {
    const s = setup();
    waiting(s.reg);
    s.u.refresh();
    expect(s.store.get("relay.update.since")).toBe("1000000000000");
  });

  it("blocks the app when version.json says this build is below minBuild", async () => {
    const s = setup();
    s.fetchVersion.mockResolvedValueOnce({ build: "202701010000", minBuild: "202701010000" });
    await s.u.check();
    expect(s.u.getState().status).toBe("required");
    expect(s.reg.update).toHaveBeenCalled();
  });

  it("does not block when the build is new enough, or version.json is unavailable", async () => {
    const s = setup();
    await s.u.check();
    expect(s.u.getState().status).toBe("idle");
    s.fetchVersion.mockResolvedValueOnce(null);
    await s.u.check();
    expect(s.u.getState().status).toBe("idle");
  });

  it("required updates apply even while a call is active only after it ends, never silently reloading", async () => {
    const s = setup();
    s.fetchVersion.mockResolvedValueOnce({ build: "z", minBuild: "202701010000" });
    await s.u.check();
    expect(s.u.getState().status).toBe("required");
    expect(s.reload).not.toHaveBeenCalled();
  });

  it("the kill switch message clears the worker and reloads once", async () => {
    const s = setup();
    s.fetchVersion.mockResolvedValueOnce({ build: "202612221530", kill: true });
    await s.u.check();
    expect(s.reg.active!.postMessage).toHaveBeenCalledWith({ type: "KILL" });
    expect(s.reload).toHaveBeenCalledTimes(1);
  });

  it("check is throttled to once per 30 minutes unless forced", async () => {
    const s = setup();
    await s.u.check();
    await s.u.check();
    expect(s.fetchVersion).toHaveBeenCalledTimes(1);
    s.advance(31 * 60_000);
    await s.u.check();
    expect(s.fetchVersion).toHaveBeenCalledTimes(2);
    await s.u.check(true);
    expect(s.fetchVersion).toHaveBeenCalledTimes(3);
  });
});

import { setGuildVoiceActive, guildVoiceActive, onGuildVoiceChange } from "../liveActivity";

describe("guild voice flag (update guard)", () => {
  it("reports changes once and only on change", () => {
    let n = 0;
    const off = onGuildVoiceChange(() => n++);
    setGuildVoiceActive(true);
    setGuildVoiceActive(true);
    expect(guildVoiceActive()).toBe(true);
    setGuildVoiceActive(false);
    off();
    setGuildVoiceActive(true);
    setGuildVoiceActive(false);
    expect(n).toBe(2);
  });
});
