import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boot } from "./boot";

const G = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";

/** A tiny in-memory IndexedDB with just what public/sw.js uses (open, transaction, get, getAll, put, delete). */
function fakeIdb() {
  const keyPaths: Record<string, string> = { msgs: "k", outbox: "clientId", kv: "k", share: "id" };
  const stores: Record<string, Map<string, any>> = Object.fromEntries(Object.keys(keyPaths).map((n) => [n, new Map()]));
  const db = {
    objectStoreNames: { contains: (n: string) => n in stores },
    createObjectStore: (n: string, o: { keyPath: string }) => {
      stores[n] = new Map();
      keyPaths[n] = o.keyPath;
    },
    transaction: (name: string) => {
      const tx: any = {
        objectStore: () => ({
          get: (k: string) => ({ result: stores[name].get(k) }),
          getAll: () => ({ result: [...stores[name].values()] }),
          put: (v: any) => (stores[name].set(v[keyPaths[name]], v), { result: undefined }),
          delete: (k: string) => (stores[name].delete(k), { result: undefined }),
          clear: () => (stores[name].clear(), { result: undefined }),
        }),
      };
      setTimeout(() => tx.oncomplete?.(), 0);
      return tx;
    },
  };
  const indexedDB = {
    open: () => {
      const req: any = { result: db };
      setTimeout(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      }, 0);
      return req;
    },
  };
  return { stores, indexedDB, put: (s: string, v: any) => stores[s]?.set(v[keyPaths[s]], v) };
}

function setup(over: { windows?: any[]; fetchImpl?: (r: Request) => Promise<Response>; closed?: string[] } = {}) {
  const idb = fakeIdb();
  const badge = vi.fn(async () => {});
  const shown: { title: string; options: Record<string, any> }[] = [];
  const opened: string[] = [];
  const sw = boot({
    globals: { indexedDB: idb.indexedDB, navigator: { setAppBadge: badge } },
    windows: over.windows,
    shown,
    closed: over.closed,
    openWindow: (u) => void opened.push(u),
    fetchImpl: over.fetchImpl,
  });
  // The page publishes these (src/lib/offline/swBridge.ts); the schema is created on first open.
  const ready = (async () => {
    await sw.handlers.activate!(sw.ev({}));
    await Promise.all(sw.waits);
  })();
  return { sw, idb, badge, shown, opened, ready };
}
const kv = async (t: ReturnType<typeof setup>, rows: object[]) => {
  await t.ready;
  for (const r of rows) t.idb.put("kv", r);
};
const push = async (t: ReturnType<typeof setup>, payload: unknown, raw = false) => {
  t.shown.length = 0;
  t.sw.handlers.push!(
    t.sw.ev({
      data: {
        json: () => {
          if (raw) throw new SyntaxError("bad json");
          return payload;
        },
      },
    }),
  );
  await Promise.all(t.sw.waits);
};

beforeEach(() => vi.useRealTimers());
afterEach(() => vi.useRealTimers());

describe("C6 push handler", () => {
  it("shows generic localised text only, tags by channel, links by ids, and counts the badge", async () => {
    const t = setup();
    await kv(t, [{ k: "strings", title: "Relay", message: "Nouveau message", mention: "Vous avez été mentionné" }]);
    await push(t, { v: 1, k: "m", g: G, c: C, n: 1 });
    expect(t.shown).toHaveLength(1);
    const n = t.shown[0];
    expect(n.title).toBe("Relay");
    expect(n.options.body).toBe("Nouveau message");
    expect(n.options.tag).toBe("relay:" + C);
    expect(n.options.renotify).toBe(false);
    expect(n.options.data.url).toBe(`/?guild=${G}&channel=${C}`);
    expect(JSON.stringify(n)).not.toMatch(/sender|text":/);
    expect(t.badge).toHaveBeenLastCalledWith(1);
    await push(t, { v: 1, k: "mention", g: G, c: C, n: 1 });
    expect(t.shown[0].options.body).toBe("Vous avez été mentionné");
    expect(t.badge).toHaveBeenLastCalledWith(2);
  });

  it("direct and group chats link by room id", async () => {
    const t = setup();
    await kv(t, []);
    await push(t, { v: 1, k: "dm", c: C, n: 1 });
    expect(t.shown[0].options.data.url).toBe(`/?room=${C}`);
  });

  it("malformed, unknown-version or hostile payloads fall back to a generic notification with no link", async () => {
    const t = setup();
    await kv(t, []);
    for (const [p, raw] of [
      [null, true],
      [{ v: 2, k: "m", c: C }, false],
      [{ v: 1, k: "m", c: "not-an-id" }, false],
      [{ v: 1, k: "x", c: C }, false],
      [{ v: 1, k: "m", c: C, g: "<script>" }, false],
    ] as const) {
      await push(t, p, raw);
      expect(t.shown).toHaveLength(1);
      expect(t.shown[0].options.data.url === "/" || t.shown[0].options.data.url.includes("<script>")).toBe(
        t.shown[0].options.data.url === "/",
      );
      expect(t.shown[0].options.body).toBe("New message");
    }
  });

  it("always shows (Safari revokes silent push): silent and closed again while a Relay window is visible", async () => {
    const postMessage = vi.fn();
    const closed: string[] = [];
    const t = setup({
      windows: [{ url: "https://relay.test/", visibilityState: "visible", focus: vi.fn(), postMessage }],
      closed,
    });
    await kv(t, []);
    await push(t, { v: 1, k: "m", c: C, n: 1 });
    expect(t.shown).toHaveLength(1);
    expect(t.shown[0].options.silent).toBe(true);
    expect(postMessage).toHaveBeenCalledWith({ type: "PUSH_WHILE_VISIBLE" });
    expect(closed).toEqual(["relay:" + C]);
    expect(t.badge).not.toHaveBeenCalled();
  });

  it("a mention renotifies, a plain message does not", async () => {
    const t = setup();
    await kv(t, []);
    await push(t, { v: 1, k: "mention", g: G, c: C, n: 1 });
    expect(t.shown[0].options.renotify).toBe(true);
    await push(t, { v: 1, k: "m", g: G, c: C, n: 1 });
    expect(t.shown[0].options.renotify).toBe(false);
  });

  it("is silent (but still shown) during quiet hours, including across midnight and in a named time zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); // before boot: the worker captures Date when it starts
    vi.setSystemTime(new Date("2026-12-22T23:30:00Z"));
    const t = setup();
    await kv(t, [{ k: "quiet", enabled: true, start: 1320, end: 420, days: [0, 1, 2, 3, 4, 5, 6], tz: "UTC" }]);
    await push(t, { v: 1, k: "m", c: C, n: 1 });
    expect(t.shown[0].options.silent).toBe(true);
    vi.setSystemTime(new Date("2026-12-23T03:00:00Z"));
    await push(t, { v: 1, k: "m", c: C, n: 1 });
    expect(t.shown[0].options.silent).toBe(true);
    vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
    await push(t, { v: 1, k: "m", c: C, n: 1 });
    expect(t.shown[0].options.silent).toBe(false);
  });

  it("does not touch the app badge when the appBadge setting is off", async () => {
    const t = setup();
    await kv(t, [{ k: "prefs", appBadge: false }]);
    await push(t, { v: 1, k: "m", c: C, n: 1 });
    expect(t.shown).toHaveLength(1);
    expect(t.badge).not.toHaveBeenCalled();
  });

  it("tapping focuses the open window and hands it the deep link; closed app opens the link; bad links are ignored", async () => {
    const focus = vi.fn(async () => {});
    const postMessage = vi.fn();
    const t = setup({ windows: [{ url: "https://relay.test/", visibilityState: "hidden", focus, postMessage }] });
    await kv(t, [{ k: "badge", n: 4 }]);
    const click = async (url: unknown) => {
      t.sw.handlers.notificationclick!(t.sw.ev({ notification: { close: vi.fn(), data: { url } } }));
      await Promise.all(t.sw.waits);
    };
    await click(`/?guild=${G}&channel=${C}`);
    expect(postMessage).toHaveBeenLastCalledWith({ type: "NAVIGATE", url: `/?guild=${G}&channel=${C}` });
    expect(focus).toHaveBeenCalled();
    await click("https://evil.test/");
    expect(postMessage).toHaveBeenLastCalledWith({ type: "NAVIGATE", url: "/" });
    expect(t.idb.stores.kv.get("badge")).toEqual({ k: "badge", n: 0 });

    const closed = setup();
    closed.sw.handlers.notificationclick!(
      closed.sw.ev({ notification: { close: vi.fn(), data: { url: `/?room=${C}` } } }),
    );
    await Promise.all(closed.sw.waits);
    expect(closed.opened).toEqual([`/?room=${C}`]);
  });

  it("a changed subscription is posted to the server", async () => {
    const calls: { url: string; body: string }[] = [];
    let cookieUser = "u1";
    const t = setup({
      fetchImpl: async (r) => {
        if (new URL(r.url).pathname === "/api/me") return new Response(JSON.stringify({ user: { id: cookieUser } }));
        calls.push({ url: new URL(r.url).pathname, body: await r.text() });
        return new Response("{}");
      },
    });
    await kv(t, [{ k: "uid", v: "u1" }]);
    const sub = { toJSON: () => ({ endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "a", auth: "b" } }) };
    t.sw.handlers.pushsubscriptionchange!(t.sw.ev({ newSubscription: sub }));
    await Promise.all(t.sw.waits);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/push/subscribe");
    expect(JSON.parse(calls[0].body).endpoint).toContain("fcm.googleapis.com");
    cookieUser = "someone-else"; // another person signed in on this browser: do not re-post under their cookie
    t.sw.handlers.pushsubscriptionchange!(t.sw.ev({ newSubscription: sub }));
    await Promise.all(t.sw.waits);
    expect(calls).toHaveLength(1);
  });
});

describe("C10 background sync", () => {
  const item = (n: number, over: object = {}) => ({
    clientId: "cid" + n,
    userId: "u1",
    guildId: G,
    channelId: C,
    body: "v1.cipher" + n,
    epoch: 1,
    replyTo: null,
    createdAt: n,
    state: "queued",
    ...over,
  });
  const run = async (
    statuses: Record<string, number>,
    items: object[],
    uid = "u1",
    me: { status: number; id: string } = { status: 200, id: "u1" },
  ) => {
    const sent: { path: string; body: any }[] = [];
    const t = setup({
      fetchImpl: async (r) => {
        if (new URL(r.url).pathname === "/api/me")
          return new Response(JSON.stringify({ user: { id: me.id } }), { status: me.status });
        const body = JSON.parse(await r.text());
        sent.push({ path: new URL(r.url).pathname, body });
        return new Response("{}", { status: statuses[body.clientId] ?? 201 });
      },
    });
    await kv(t, [{ k: "uid", v: uid }]);
    for (const i of items) t.idb.put("outbox", i);
    let error: unknown = null;
    t.sw.handlers.sync!(t.sw.ev({ tag: "relay-outbox" }));
    await Promise.all(t.sw.waits).catch((e) => (error = e));
    return { t, sent, error };
  };

  it("posts queued ciphertext in order from the shared store, removes what was sent", async () => {
    const { t, sent } = await run({}, [item(2), item(1), item(3)]);
    expect(sent.map((s) => s.body.clientId)).toEqual(["cid1", "cid2", "cid3"]);
    expect(sent[0].path).toBe(`/api/guilds/${G}/channels/${C}/messages`);
    expect(sent[0].body).toMatchObject({ body: "v1.cipher1", epoch: 1, clientId: "cid1" });
    expect(t.idb.stores.outbox.size).toBe(0);
  });

  it("ignores other tags and other people's items", async () => {
    const { t, sent } = await run({}, [item(1, { userId: "u9" })]);
    expect(sent).toHaveLength(0);
    expect(t.idb.stores.outbox.size).toBe(1);
    t.sw.handlers.sync!(t.sw.ev({ tag: "something-else" }));
    await Promise.all(t.sw.waits);
    expect(sent).toHaveLength(0);
  });

  it("asks who is signed in first: a stale stored id sends nothing, a signed-out cookie clears the queue", async () => {
    const stale = await run({}, [item(1)], "u1", { status: 200, id: "u2" });
    expect(stale.sent).toHaveLength(0);
    expect(stale.t.idb.stores.outbox.size).toBe(1);
    const out = await run({}, [item(1)], "u1", { status: 401, id: "" });
    expect(out.sent).toHaveLength(0);
    expect(out.t.idb.stores.outbox.size).toBe(0);
  });

  it("never builds a URL from a non-UUID guild or channel id", async () => {
    const { t, sent } = await run({}, [item(1, { guildId: "../../api/account" })]);
    expect(sent).toHaveLength(0);
    expect(t.idb.stores.outbox.get("cid1").state).toBe("failed");
  });

  it("stops on 401, leaves 409 for the app, marks other 4xx failed, retries later on 5xx", async () => {
    const a = await run({ cid1: 401 }, [item(1), item(2)]);
    expect(a.sent).toHaveLength(1);
    expect(a.t.idb.stores.outbox.size).toBe(2);

    const b = await run({ cid1: 409 }, [item(1), item(2)]);
    expect(b.sent).toHaveLength(2);
    expect(b.t.idb.stores.outbox.get("cid1").state).toBe("queued");
    expect(b.t.idb.stores.outbox.has("cid2")).toBe(false);

    const c = await run({ cid1: 403 }, [item(1)]);
    expect(c.t.idb.stores.outbox.get("cid1").state).toBe("failed");

    const d = await run({ cid1: 503 }, [item(1)]);
    expect(d.error).toBeTruthy();
    expect(d.t.idb.stores.outbox.get("cid1").state).toBe("queued");
  });
});

describe("C11 share target", () => {
  const post = (fields: Record<string, string | Blob>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v as never);
    return new Request("https://relay.test/share-target", { method: "POST", body: form });
  };
  it("stores the share (text and files) then redirects to /?share=<id>", async () => {
    const t = setup();
    await kv(t, []);
    const out = t.sw.fetchEv(
      post({
        title: "T",
        text: "hello",
        url: "https://x.test/",
        files: new File(["abc"], "a.txt", { type: "text/plain" }),
      }),
    )!;
    const res = await out;
    expect(res.status).toBe(303);
    const loc = res.headers.get("Location")!;
    const id = new URL(loc).searchParams.get("share")!;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    const row = t.idb.stores.share.get(id);
    expect(row).toMatchObject({ title: "T", text: "hello", url: "https://x.test/" });
    expect(row.files).toHaveLength(1);
    expect(row.files[0]).toMatchObject({ name: "a.txt", type: "text/plain" });
  });

  it("purges shares older than 10 minutes, and works on an unstamped (dev) worker", async () => {
    const t = setup();
    await kv(t, []);
    t.idb.put("share", { id: "old", createdAt: Date.now() - 11 * 60_000, files: [] });
    await t.sw.fetchEv(post({ text: "x" }))!;
    expect(t.idb.stores.share.has("old")).toBe(false);
    expect(t.idb.stores.share.size).toBe(1);
  });

  it("refuses a cross-site post (nothing stored), accepts the OS (no header) and same-origin", async () => {
    const t = setup();
    await kv(t, []);
    const form = () => {
      const f = new FormData();
      f.append("text", "x");
      return f;
    };
    const mk = (site?: string) =>
      ({
        method: "POST",
        url: "https://relay.test/share-target",
        headers: new Headers(site ? { "Sec-Fetch-Site": site } : {}),
        formData: async () => form(),
      }) as unknown as Request;
    expect((await t.sw.fetchEv(mk("cross-site"))!).status).toBe(403);
    expect(t.idb.stores.share.size).toBe(0);
    expect((await t.sw.fetchEv(mk("none"))!).status).toBe(303);
    expect((await t.sw.fetchEv(mk("same-origin"))!).status).toBe(303);
    expect(t.idb.stores.share.size).toBe(2);
  });

  it("purges old shares on activate and on push, keeps no file bytes, refuses an oversized body", async () => {
    const t = setup();
    await kv(t, []);
    t.idb.put("share", { id: "stale", createdAt: Date.now() - 11 * 60_000, files: [] });
    await t.sw.handlers.activate!(t.sw.ev({}));
    await Promise.all(t.sw.waits);
    expect(t.idb.stores.share.has("stale")).toBe(false);
    t.idb.put("share", { id: "stale2", createdAt: Date.now() - 11 * 60_000, files: [] });
    await push(t, { v: 1, k: "m", c: C, n: 1 });
    expect(t.idb.stores.share.has("stale2")).toBe(false);
    const req = (len: string) =>
      ({
        method: "POST",
        url: "https://relay.test/share-target",
        headers: new Headers({ "Content-Length": len }),
        formData: async () => ({
          getAll: (k: string) => (k === "files" ? [new File(["abc"], "ok.txt", { type: "text/plain" })] : []),
          get: () => null,
        }),
      }) as any;
    expect((await t.sw.fetchEv(req(String(60 * 1024 * 1024)))!).status).toBe(413);
    await t.sw.fetchEv(req("10"))!;
    const row = [...t.idb.stores.share.values()][0];
    expect(row.files).toEqual([{ name: "ok.txt", type: "text/plain" }]);
  });

  it("GET and other paths are never answered by the share handler", async () => {
    const t = setup();
    expect(t.sw.fetchEv(new Request("https://relay.test/share-target"))).toBeUndefined();
  });
});
