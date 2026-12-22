import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  pushKey: vi.fn(),
  request: vi.fn(),
  reg: null as unknown,
  pushEnabled: true,
}));
vi.mock("../api", () => ({
  api: { pushKey: h.pushKey, pushUnsubscribe: vi.fn(async () => ({})) },
  request: h.request,
}));
vi.mock("../pwa", () => ({ registerServiceWorker: async () => h.reg }));
vi.mock("../settingsStore", () => ({
  settingsStore: () => ({
    resolved: () => ({ pushEnabled: { value: h.pushEnabled } }),
    set: vi.fn(),
    getSnapshot: () => ({ doc: { user: {}, userServer: {}, userChannel: {} } }),
    subscribe: () => () => {},
  }),
}));

import { computePushPrefs, createMirror, deviceIdOf, deviceLabel, maintainPush } from "../pwaPush";

const b64url = (bytes: number[]) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const SERVER_KEY = b64url([4, 1, 2, 3, 4, 5]);

const keyBuf = (k: string) => {
  const b = k.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b + "===".slice((b.length + 3) % 4)), (c) => c.charCodeAt(0)).buffer;
};

function fakeReg(subKey: string | null) {
  const sub = {
    endpoint: "https://fcm.googleapis.com/x/1",
    options: { applicationServerKey: subKey ? keyBuf(subKey) : null },
    unsubscribe: vi.fn(async () => true),
    toJSON: () => ({ endpoint: "https://fcm.googleapis.com/x/1", keys: { p256dh: "p", auth: "a" } }),
  };
  const subscribe = vi.fn(async () => ({
    ...sub,
    endpoint: "https://fcm.googleapis.com/x/2",
    toJSON: () => ({ endpoint: "https://fcm.googleapis.com/x/2", keys: { p256dh: "p", auth: "a" } }),
  }));
  return { sub, subscribe, reg: { pushManager: { getSubscription: async () => sub, subscribe } } };
}

let requestPermission: ReturnType<typeof vi.fn>;
beforeEach(() => {
  localStorage.clear();
  h.pushKey.mockReset();
  h.request.mockReset().mockResolvedValue({ ok: true, refreshed: true });
  h.pushEnabled = true;
  requestPermission = vi.fn(async () => "granted");
  vi.stubGlobal(
    "Notification",
    Object.assign(function () {}, { permission: "granted", requestPermission }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("push client", () => {
  it("never asks for permission by itself, and does nothing when push is off or blocked", async () => {
    const { reg } = fakeReg(SERVER_KEY);
    h.reg = reg;
    h.pushKey.mockResolvedValue({ key: SERVER_KEY });
    h.pushEnabled = false;
    expect(await maintainPush()).toBe("skipped");
    h.pushEnabled = true;
    (Notification as unknown as { permission: string }).permission = "default";
    expect(await maintainPush()).toBe("skipped");
    expect(requestPermission).not.toHaveBeenCalled();
    expect(h.request).not.toHaveBeenCalled();
  });

  it("a changed server key re-subscribes and re-registers the device", async () => {
    const { reg, sub, subscribe } = fakeReg(b64url([4, 9, 9, 9]));
    h.reg = reg;
    h.pushKey.mockResolvedValue({ key: SERVER_KEY });
    expect(await maintainPush()).toBe("resubscribed");
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(subscribe).toHaveBeenCalledOnce();
    expect(h.request).toHaveBeenCalledWith("/api/push/subscribe", expect.objectContaining({ method: "POST" }));
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("refreshes once a day only, and re-registers a device the server dropped (404)", async () => {
    const { reg } = fakeReg(SERVER_KEY);
    h.reg = reg;
    h.pushKey.mockResolvedValue({ key: SERVER_KEY });
    const day = 24 * 3600_000;
    expect(await maintainPush(1_000_000_000_000)).toBe("refreshed");
    expect(h.request).toHaveBeenLastCalledWith("/api/push/refresh", expect.objectContaining({ method: "POST" }));
    h.request.mockClear();
    expect(await maintainPush(1_000_000_000_000 + day / 2)).toBe("ok");
    expect(h.request).not.toHaveBeenCalled();
    h.request.mockRejectedValueOnce({ status: 404 });
    expect(await maintainPush(1_000_000_000_000 + day * 2)).toBe("refreshed");
    expect(h.request).toHaveBeenLastCalledWith("/api/push/subscribe", expect.anything());
  });

  it("labels are short and device ids match the server's (first 16 bytes of SHA-256, base64url)", async () => {
    expect(deviceLabel("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36")).toBe(
      "Chrome on Linux",
    );
    expect(deviceLabel("x".repeat(200)).length).toBeLessThanOrEqual(40);
    const id = await deviceIdOf("https://fcm.googleapis.com/x/1");
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});

describe("push prefs mirror", () => {
  const G = "11111111-1111-4111-8111-111111111111";
  const C1 = "22222222-2222-4222-8222-222222222222";
  const C2 = "33333333-3333-4333-8333-333333333333";
  const now = 1_700_000_000_000;

  it("maps channel > server > account levels, active mutes, DND, and ignores expired ones", () => {
    const p = computePushPrefs({
      now,
      presence: "dnd",
      user: { notifyLevel: "mentions" },
      server: { notifyLevel: "inherit", notifyMuteUntil: now + 1000 },
      channels: [
        { id: C1, values: { notifyLevel: "nothing" } },
        { id: C2, values: { notifyMuteUntil: now - 5 } },
        { id: G, values: undefined },
      ],
    });
    expect(p.level).toBe("mentions");
    expect(p.mutedUntil).toBe(now + 1000);
    expect(p.dndUntil).toBeGreaterThan(now);
    expect(p.channels).toEqual([
      { channelId: C1, level: "nothing", mutedUntil: 0 },
      { channelId: C2, level: "mentions", mutedUntil: 0 },
    ]);
    const plain = computePushPrefs({ now, user: {}, channels: [] });
    expect(plain).toEqual({ level: "all", mutedUntil: 0, dndUntil: 0, channels: [] });
  });

  it("mirrors the suppress @everyone / roles switches (server over account)", () => {
    const a = computePushPrefs({ now, user: { notifySuppressEveryone: "on" }, channels: [] });
    expect(a.suppressEveryone).toBe(true);
    expect(a.suppressRoles).toBeUndefined();
    const b = computePushPrefs({
      now,
      user: { notifySuppressEveryone: "on", notifySuppressRoles: "on" },
      server: { notifySuppressEveryone: "off" },
      channels: [],
    });
    expect(b.suppressEveryone).toBeUndefined();
    expect(b.suppressRoles).toBe(true);
  });

  it("caps channel overrides at 20", () => {
    const channels = Array.from({ length: 30 }, (_, i) => ({
      id: `${i}`.padStart(8, "0") + "-0000-4000-8000-000000000000",
      values: { notifyLevel: "nothing" },
    }));
    expect(computePushPrefs({ now, user: {}, channels }).channels).toHaveLength(20);
  });

  it("debounces: a burst sends one PUT, an unchanged value sends none", async () => {
    vi.useFakeTimers();
    const put = vi.fn(async () => {});
    let level = "all";
    const m = createMirror({
      last: new Map(),
      enabled: () => true,
      compute: () => ({ level: level as "all", mutedUntil: 0, dndUntil: 0, channels: [] }),
      put,
    });
    for (let i = 0; i < 6; i++) {
      m.schedule(G);
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(put).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2100);
    expect(put).toHaveBeenCalledTimes(1);
    m.schedule(G);
    await vi.advanceTimersByTimeAsync(2100);
    expect(put).toHaveBeenCalledTimes(1);
    level = "mentions";
    m.schedule(G);
    await vi.advanceTimersByTimeAsync(2100);
    expect(put).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("sends nothing while push is off", async () => {
    vi.useFakeTimers();
    const put = vi.fn(async () => {});
    const m = createMirror({
      last: new Map(),
      enabled: () => false,
      compute: () => ({ level: "all", mutedUntil: 0, dndUntil: 0, channels: [] }),
      put,
    });
    m.schedule(G);
    await vi.advanceTimersByTimeAsync(3000);
    expect(put).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
