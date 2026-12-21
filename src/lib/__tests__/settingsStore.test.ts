import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseBlob } from "../../../shared/settings";
import { SettingsStore, type Transport } from "../settingsStore";

const SERVER = "11111111-1111-4111-8111-111111111111";

function fakeServer(initial: { blob: string | null; version: number } = { blob: null, version: 0 }) {
  const db = { ...initial };
  const puts: { blob: string; version: number }[] = [];
  const transport: Transport = {
    get: async () => ({ ...db }),
    put: async (blob, version) => {
      puts.push({ blob, version });
      if (version !== db.version) return { ok: false, blob: db.blob, version: db.version };
      db.blob = blob;
      db.version += 1;
      return { ok: true, version: db.version };
    },
  };
  return { db, puts, transport };
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("settings store", () => {
  it("coalesces edits into one write after 2 s", async () => {
    const srv = fakeServer();
    const store = new SettingsStore(srv.transport);
    store.set("user", "theme", "dark");
    store.set("user", "messageSize", 18);
    await vi.advanceTimersByTimeAsync(1900);
    expect(srv.puts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(srv.puts).toHaveLength(1);
    expect(parseBlob(srv.puts[0].blob).user).toEqual({ theme: "dark", messageSize: 18 });
    expect(store.getSnapshot()).toMatchObject({ version: 1, dirty: false });
    store.dispose();
  });

  it("resolves device over user, and never sends device values", async () => {
    const srv = fakeServer();
    const store = new SettingsStore(srv.transport);
    store.set("user", "wallpaper", "dots");
    store.set("device", "wallpaper", "grid");
    store.set("device", "uiScale", 110);
    expect(store.resolved().wallpaper).toEqual({ value: "grid", source: "device" });
    await vi.advanceTimersByTimeAsync(2100);
    expect(srv.puts[0].blob).not.toContain("uiScale");
    expect(srv.puts[0].blob).not.toContain("grid");
    expect(JSON.parse(localStorage.getItem("relay:settings:device:v1")!)).toEqual({ wallpaper: "grid", uiScale: 110 });
    store.dispose();
  });

  it("refuses invalid, out-of-scope and unknown writes without touching state", () => {
    const store = new SettingsStore(fakeServer().transport);
    expect(store.set("user", "messageSize", 99)).toEqual({ ok: false, reason: "must be 12 to 22" });
    expect(store.set("user", "uiScale", 100)).toMatchObject({ ok: false, reason: "scope" });
    expect(store.set("user", "evil", 1)).toMatchObject({ ok: false, reason: "unknown" });
    expect(store.set("app", "maintenance", true)).toMatchObject({ ok: false });
    expect(store.set("userServer", "presence", "dnd")).toMatchObject({ ok: false, reason: "id" });
    expect(store.getSnapshot().dirty).toBe(false);
    store.dispose();
  });

  it("per-server overrides win over the account value only in that server", () => {
    const store = new SettingsStore(fakeServer().transport);
    store.set("user", "presence", "online");
    store.set("userServer", "presence", "dnd", SERVER);
    expect(store.resolved({ serverId: SERVER }).presence).toEqual({ value: "dnd", source: "userServer" });
    expect(store.resolved().presence.value).toBe("online");
    store.dispose();
  });

  it("keeps edits across a reload (local cache) and sends them", async () => {
    const srv = fakeServer();
    const first = new SettingsStore(srv.transport);
    first.set("user", "theme", "dark");
    first.dispose(); // closed before the timer fired
    const second = new SettingsStore(srv.transport);
    expect(second.resolved().theme.value).toBe("dark");
    await vi.advanceTimersByTimeAsync(2100);
    expect(parseBlob(srv.db.blob).user.theme).toBe("dark");
    second.dispose();
  });

  it("on a version conflict merges the other device's keys under ours and retries", async () => {
    const srv = fakeServer({ blob: JSON.stringify({ v: 1, user: { font: "serif", theme: "light" } }), version: 3 });
    const store = new SettingsStore(srv.transport);
    store.set("user", "theme", "dark"); // local version is 0, server is at 3
    await vi.advanceTimersByTimeAsync(2100);
    expect(srv.puts.map((p) => p.version)).toEqual([0, 3]);
    expect(parseBlob(srv.db.blob).user).toEqual({ font: "serif", theme: "dark" });
    expect(store.getSnapshot().version).toBe(4);
    store.dispose();
  });

  it("refresh adopts a newer server copy when nothing is pending", async () => {
    const srv = fakeServer({ blob: JSON.stringify({ v: 1, user: { theme: "dark" } }), version: 2 });
    const store = new SettingsStore(srv.transport);
    await store.refresh();
    expect(store.resolved().theme.value).toBe("dark");
    expect(store.getSnapshot().version).toBe(2);
    store.dispose();
  });

  it("refresh keeps unsent local edits on top of a newer server copy", async () => {
    const srv = fakeServer({ blob: JSON.stringify({ v: 1, user: { font: "mono", theme: "light" } }), version: 2 });
    const store = new SettingsStore(srv.transport);
    store.set("user", "theme", "dark");
    await store.refresh();
    expect(parseBlob(srv.db.blob).user).toEqual({ font: "mono", theme: "dark" });
    store.dispose();
  });

  it("syncs across tabs through the storage event", () => {
    const a = new SettingsStore(fakeServer().transport);
    const seen = vi.fn();
    a.subscribe(seen);
    localStorage.setItem(
      "relay:settings:blob:v1",
      JSON.stringify({ text: JSON.stringify({ v: 1, user: { theme: "dark" } }), version: 1, dirty: false }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: "relay:settings:blob:v1" }));
    expect(a.resolved().theme.value).toBe("dark");
    expect(seen).toHaveBeenCalled();
    a.dispose();
  });

  it("ignores a corrupt or hostile cache", () => {
    localStorage.setItem("relay:settings:blob:v1", "{not json");
    localStorage.setItem("relay:settings:device:v1", JSON.stringify({ uiScale: 9999, evil: 1, theme: "dark" }));
    const store = new SettingsStore(fakeServer().transport);
    expect(store.getSnapshot().device).toEqual({ theme: "dark" });
    expect(store.getSnapshot().doc.user).toEqual({});
    store.dispose();
  });
});
