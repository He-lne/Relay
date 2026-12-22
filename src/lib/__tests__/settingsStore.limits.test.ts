import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blobBytes, checkBlobLimits, emptyBlob, MAX_BLOB_BYTES, serializeBlob } from "../../../shared/settings";
import { MAX_NAME, MAX_PRESETS } from "../../../shared/theme/schema";
import { SettingsStore, type Transport } from "../settingsStore";

const id = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const worstTheme = JSON.stringify({
  name: "€".repeat(MAX_NAME), // 3 bytes per character
  base: "light",
  radius: 12,
  colors: Object.fromEntries(
    ["accent", "accent2", "bg", "surface", "text", "muted", "link", "danger", "mention"].map((k) => [k, "#123456"]),
  ),
});

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

function transport(put: Transport["put"]): Transport & { put: ReturnType<typeof vi.fn> } {
  return { get: async () => ({ blob: null, version: 0 }), put: vi.fn(put) };
}

/** Same logic as the real store with a small cap, so the refusal path is reachable. */
class SmallStore extends SettingsStore {
  protected override within(text: string) {
    return blobBytes(text) <= 600;
  }
}

describe("budget (R1)", () => {
  it("ten worst-case presets + the active theme + every per-server and per-channel override fit in the blob cap", () => {
    const b = emptyBlob();
    for (let n = 0; n < 64; n++) {
      b.userServer[id(n)] = { accentColor: "#aabbcc", bubbleColor: "#ccbbaa" };
      b.userChannel[id(n)] = { wallpaper: "lavender" };
    }
    b.user.themePresets = Array(MAX_PRESETS).fill(worstTheme);
    b.user.customTheme = worstTheme;
    const text = serializeBlob(b);
    expect(blobBytes(text)).toBeLessThan(MAX_BLOB_BYTES);
    expect(checkBlobLimits(text).ok).toBe(true);
  });
});

describe("blob size handling", () => {
  it("refuses a write that would exceed the cap, keeps the document intact, and allows shrinking", () => {
    const store = new SmallStore(transport(async () => ({ ok: true, version: 1 })));
    let refusedAt = -1;
    for (let n = 0; n < 20; n++) {
      const r = store.set("userServer", "accentColor", "#aabbcc", id(n));
      if (!r.ok) {
        expect(r.reason).toBe("blob_too_large");
        refusedAt = n;
        break;
      }
    }
    expect(refusedAt).toBeGreaterThan(0);
    const doc = store.getSnapshot().doc;
    expect(Object.keys(doc.userServer)).toHaveLength(refusedAt); // nothing dropped, the refused one not added
    expect(blobBytes(serializeBlob(doc))).toBeLessThanOrEqual(600);
    // the same refusal is visible beforehand through fits()
    expect(store.fits("user", "customTheme", worstTheme)).toBe(false);
    // shrinking is always allowed
    expect(store.set("userServer", "accentColor", "indigo", id(0)).ok).toBe(true);
    expect(Object.keys(store.getSnapshot().doc.userServer)).toHaveLength(refusedAt - 1);
  });

  it("fits() is true for a small write on the real store", () => {
    const store = new SettingsStore(transport(async () => ({ ok: true, version: 1 })));
    expect(store.fits("user", "customTheme", worstTheme)).toBe(true);
  });

  it("stops after a 413 from the server, shows the state, and never retries the same document on a timer", async () => {
    const t = transport(async () => ({ ok: false, tooLarge: true }));
    const store = new SettingsStore(t, 100);
    store.set("user", "highContrast", true);
    await vi.advanceTimersByTimeAsync(150);
    expect(t.put).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().tooLarge).toBe(true);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(t.put).toHaveBeenCalledTimes(1);
    store.dispose();
  });

  it("clears the 'too large' state when the user edits again, and then sends", async () => {
    let answer: "413" | "ok" = "413";
    const t = transport(async () => (answer === "413" ? { ok: false, tooLarge: true } : { ok: true, version: 1 }));
    const store = new SettingsStore(t, 100);
    store.set("user", "highContrast", true);
    await vi.advanceTimersByTimeAsync(150);
    expect(store.getSnapshot().tooLarge).toBe(true);
    answer = "ok";
    store.set("user", "highContrast", false);
    expect(store.getSnapshot().tooLarge).toBe(false);
    await vi.advanceTimersByTimeAsync(150);
    expect(t.put).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot()).toMatchObject({ dirty: false, tooLarge: false });
    store.dispose();
  });

  it("does not even send a document that is over the cap (checked before the request)", async () => {
    const t = transport(async () => ({ ok: true, version: 1 }));
    // Force an over-cap document straight into the cache the way an older client could have left one.
    const big = emptyBlob();
    for (let n = 0; n < 12; n++) big.userServer[id(n)] = { accentColor: "#aabbcc" };
    big.user.highContrast = true;
    localStorage.setItem(
      "relay:settings:blob:v1",
      JSON.stringify({ text: serializeBlob(big), version: 0, dirty: true }),
    );
    const s2 = new SmallStore(t, 100);
    await vi.advanceTimersByTimeAsync(150);
    expect(blobBytes(serializeBlob(s2.getSnapshot().doc))).toBeGreaterThan(600);
    expect(t.put).not.toHaveBeenCalled();
    expect(s2.getSnapshot().tooLarge).toBe(true);
    s2.dispose();
  });
});

describe("resolved() cost", () => {
  it("returns the same object until the state changes (it runs for every incoming message)", () => {
    const store = new SettingsStore(transport(async () => ({ ok: true, version: 1 })));
    const a = store.resolved();
    expect(store.resolved()).toBe(a);
    expect(store.resolved({ serverId: id(1) })).not.toBe(a);
    store.set("user", "notifyVolume", 40);
    const b = store.resolved();
    expect(b).not.toBe(a);
    expect(b.notifyVolume.value).toBe(40);
    store.dispose();
  });

  it("coalesces a burst of changes into one network write", async () => {
    const t = transport(async () => ({ ok: true, version: 1 }));
    const store = new SettingsStore(t, 2000);
    for (let v = 10; v <= 90; v += 10) store.set("user", "notifyVolume", v);
    await vi.advanceTimersByTimeAsync(2100);
    expect(t.put).toHaveBeenCalledTimes(1);
    store.dispose();
  });
});
