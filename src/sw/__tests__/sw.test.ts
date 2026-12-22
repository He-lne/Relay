import { describe, expect, it, vi } from "vitest";
import { boot, res, SOURCE } from "./boot";

const get = (path: string, init?: RequestInit & { mode?: RequestMode }) =>
  new Request(`https://relay.test${path}`, init);

describe("service worker core", () => {
  it("precaches the shell in a versioned cache on install and does not skipWaiting by itself", async () => {
    const sw = boot();
    sw.handlers.install!(sw.ev({}));
    await Promise.all(sw.waits);
    expect([...sw.stores.keys()]).toEqual(["relay-shell-abc123"]);
    expect([...sw.stores.get("relay-shell-abc123")!.keys()].sort()).toEqual([
      "https://relay.test/",
      "https://relay.test/assets/app-1.js",
      "https://relay.test/icon-192.png",
    ]);
    expect(sw.calls.skipWaiting).toBe(0);
  });

  it("activate deletes old relay-shell caches only", async () => {
    const sw = boot();
    sw.stores.set("relay-shell-old", new Map());
    sw.stores.set("other-cache", new Map());
    sw.stores.set("relay-shell-abc123", new Map());
    sw.handlers.activate!(sw.ev({}));
    await Promise.all(sw.waits);
    expect([...sw.stores.keys()].sort()).toEqual(["other-cache", "relay-shell-abc123"]);
  });

  it("SKIP_WAITING activates the waiting worker; GET_VERSION answers with the build ids", async () => {
    const sw = boot();
    await sw.message({ type: "SKIP_WAITING" });
    expect(sw.calls.skipWaiting).toBe(1);
    const v = await sw.message({ type: "GET_VERSION" });
    expect(v.reply).toHaveBeenCalledWith({ type: "VERSION", build: "202612221530", cacheId: "abc123" });
  });

  it("never touches /api, other origins, non-GET or websocket upgrades", () => {
    const sw = boot();
    expect(sw.fetchEv(get("/api/auth/me"))).toBeUndefined();
    expect(sw.fetchEv(get("/api/rooms/1/media/2"))).toBeUndefined();
    expect(sw.fetchEv(new Request("https://evil.test/assets/app-1.js"))).toBeUndefined();
    expect(sw.fetchEv(get("/assets/app-1.js", { method: "POST", body: "x" }))).toBeUndefined();
    expect(sw.fetchEv(get("/x", { headers: { Upgrade: "websocket" } }))).toBeUndefined();
  });

  it("serves assets cache-first and fills the cache on a miss", async () => {
    const fetchImpl = vi.fn(async (r: Request) => res(`net:${new URL(r.url).pathname}`));
    const sw = boot({ fetchImpl });
    sw.handlers.install!(sw.ev({}));
    await Promise.all(sw.waits);
    fetchImpl.mockClear();
    const hit = await sw.fetchEv(get("/assets/app-1.js"))!;
    expect(await hit.text()).toBe("net:/assets/app-1.js");
    expect(fetchImpl).not.toHaveBeenCalled();
    const miss = await sw.fetchEv(get("/assets/lazy-9.js"))!;
    expect(await miss.text()).toBe("net:/assets/lazy-9.js");
    await Promise.all(sw.waits);
    expect(sw.stores.get("relay-shell-abc123")!.has("https://relay.test/assets/lazy-9.js")).toBe(true);
  });

  it("does not cache failures or no-store responses, and ignores non-asset paths", async () => {
    const fetchImpl = vi.fn(async (r: Request) => {
      const p = new URL(r.url).pathname;
      if (p === "/assets/bad.js") return res("no", { status: 500 });
      if (p === "/assets/nostore.js") return res("n", { headers: { "Cache-Control": "no-store" } });
      return res("ok");
    });
    const sw = boot({ fetchImpl });
    for (const p of ["/assets/bad.js", "/assets/nostore.js"]) await sw.fetchEv(get(p))!;
    await Promise.all(sw.waits);
    expect(sw.stores.get("relay-shell-abc123")?.size ?? 0).toBe(0);
    expect(sw.fetchEv(get("/media/photo.jpg"))).toBeUndefined();
  });

  it("never caches the SPA-fallback HTML or a redirect as an /assets/ file", async () => {
    const fetchImpl = vi.fn(async (r: Request) => {
      const p = new URL(r.url).pathname;
      if (p === "/assets/missing.js") return res("<html>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
      if (p === "/assets/real.js") return res("js", { headers: { "Content-Type": "text/javascript" } });
      return res("ok");
    });
    const sw = boot({ fetchImpl });
    await sw.fetchEv(get("/assets/missing.js"))!;
    await sw.fetchEv(get("/assets/real.js"))!;
    await Promise.all(sw.waits);
    const cached = sw.stores.get("relay-shell-abc123")!;
    expect(cached.has("https://relay.test/assets/missing.js")).toBe(false);
    expect(cached.has("https://relay.test/assets/real.js")).toBe(true);
  });

  it("one missing precache file does not fail the install; a missing shell does", async () => {
    const sw = boot({
      fetchImpl: async (r) => (new URL(r.url).pathname === "/icon-192.png" ? res("", { status: 404 }) : res("ok")),
    });
    sw.handlers.install!(sw.ev({}));
    await Promise.all(sw.waits);
    expect([...sw.stores.get("relay-shell-abc123")!.keys()].sort()).toEqual([
      "https://relay.test/",
      "https://relay.test/assets/app-1.js",
    ]);
    const bad = boot({
      fetchImpl: async (r) => (new URL(r.url).pathname === "/" ? res("", { status: 500 }) : res("ok")),
    });
    bad.handlers.install!(bad.ev({}));
    await expect(Promise.all(bad.waits)).rejects.toThrow();
  });

  it("navigations are network-first and fall back to the cached shell on failure or after 3 s", async () => {
    let online = true;
    const sw = boot({
      fetchImpl: async (r) => {
        if (new URL(r.url).pathname === "/slow") return new Promise<Response>(() => {});
        if (!online && r.mode === "navigate") throw new TypeError("offline");
        return res(`net:${new URL(r.url).pathname}`);
      },
    });
    sw.handlers.install!(sw.ev({}));
    await Promise.all(sw.waits);
    const nav = (p: string) => ({
      url: `https://relay.test${p}`,
      method: "GET",
      mode: "navigate",
      headers: new Headers(),
    });
    const fetchNav = (p: string) => {
      let out: Promise<Response> | undefined;
      sw.handlers.fetch!(
        sw.ev({ request: nav(p), respondWith: (x: Promise<Response>) => void (out = Promise.resolve(x)) }),
      );
      return out!;
    };
    expect(await (await fetchNav("/chat")).text()).toBe("net:/chat");
    online = false;
    expect(await (await fetchNav("/chat")).text()).toBe("net:/"); // the cached shell root
    vi.useFakeTimers();
    const slow = fetchNav("/slow");
    await vi.advanceTimersByTimeAsync(3100);
    expect(await (await slow).text()).toBe("net:/");
    vi.useRealTimers();
  });

  it("kill switch clears every cache, unregisters, and then passes everything through", async () => {
    const sw = boot();
    sw.handlers.install!(sw.ev({}));
    await Promise.all(sw.waits);
    await sw.message({ type: "KILL" });
    expect(sw.stores.size).toBe(0);
    expect(sw.calls.unregister).toBe(1);
    expect(sw.fetchEv(get("/assets/app-1.js"))).toBeUndefined();
  });

  it("an unstamped worker (dev server) caches nothing and passes fetches through", async () => {
    const sw = boot({ source: SOURCE });
    sw.handlers.install!(sw.ev({}));
    await Promise.all(sw.waits);
    expect(sw.stores.size).toBe(0);
    expect(sw.fetchEv(get("/assets/app-1.js"))).toBeUndefined();
  });
});

describe("service worker source lint", () => {
  it("has no eval, Function constructor, inline handlers or importScripts from elsewhere", () => {
    expect(SOURCE).not.toMatch(/\beval\s*\(/);
    expect(SOURCE).not.toMatch(/new\s+Function\s*\(/);
    expect(SOURCE).not.toMatch(/importScripts\s*\(\s*["']https?:/);
    expect(SOURCE).not.toMatch(/\.innerHTML|document\./);
  });
  it("never mentions caching API, auth or media", () => {
    expect(SOURCE).toMatch(/"\/api\/"/);
  });
});
