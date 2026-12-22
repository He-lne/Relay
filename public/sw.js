// Relay service worker: installable app shell, update-safe caching, and push notifications.
//
// Offline data lives in IndexedDB "relay-offline" (same schema as src/lib/offline/db.ts): small non-secret values (kv),
// the ciphertext outbox, and share-target files for at most 10 minutes. This worker never holds a key or plaintext.
//
// Privacy: the cache holds only public, hashed build files (JS, CSS, fonts, icons, the HTML shell), the same for
// everyone. API calls, sign-in, media, sockets and every non-GET request are never touched, so no message, key or
// user data is ever stored by this worker. Pushes carry no message content, so notifications are generic.
//
// Updates: a new worker installs in the background and waits. The page asks it to take over (SKIP_WAITING) only when
// the person agrees, so a running app is never swapped under the user. scripts/gen-sw.mjs stamps the three markers.

const BUILD = "__BUILD_ID__";
const CACHE_ID = "__CACHE_ID__";
const PRECACHE = [/*PRECACHE*/];
const STAMPED = !BUILD.startsWith("__");
const CACHE_PREFIX = "relay-shell-";
const CACHE = CACHE_PREFIX + CACHE_ID;
const NAV_TIMEOUT_MS = 3000;
let killed = false;

// ---- IndexedDB (keep in step with src/lib/offline/db.ts) ----
const DB_NAME = "relay-offline";
const DB_VERSION = 1;
const STORES = { msgs: "k", outbox: "clientId", kv: "k", share: "id" };
const ID_RE = /^[0-9a-f-]{36}$/;
const SHARE_TTL_MS = 10 * 60 * 1000;
const FLUSH_SPACING_MS = 250;
let dbp = null;

function db() {
  dbp ??= new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => {
      for (const name of Object.keys(STORES))
        if (!open.result.objectStoreNames.contains(name)) open.result.createObjectStore(name, { keyPath: STORES[name] });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  }).catch((e) => {
    dbp = null;
    throw e;
  });
  return dbp;
}

/** Runs one request in a transaction and resolves with its result when the transaction completes. */
async function idb(store, mode, run) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = run(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
const kvGet = (k) => idb("kv", "readonly", (s) => s.get(k)).catch(() => undefined);
const kvPut = (row) => idb("kv", "readwrite", (s) => s.put(row)).catch(() => undefined);

self.addEventListener("install", (event) => {
  // No skipWaiting here on purpose. An unstamped worker (dev server) caches nothing.
  if (!STAMPED) return;
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(CACHE_PREFIX) && name !== CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  const type = event.data && event.data.type;
  if (type === "SKIP_WAITING") {
    event.waitUntil(self.skipWaiting());
  } else if (type === "GET_VERSION") {
    const reply = { type: "VERSION", build: BUILD, cacheId: CACHE_ID };
    if (event.ports && event.ports[0]) event.ports[0].postMessage(reply);
    else if (event.source) event.source.postMessage(reply);
  } else if (type === "KILL") {
    // Kill switch: forget every cache, stop intercepting, and remove this worker.
    killed = true;
    event.waitUntil(
      (async () => {
        for (const name of await caches.keys()) await caches.delete(name);
        await self.registration.unregister();
      })(),
    );
  }
});

/** Only successful, same-origin responses with no cookies and no `no-store` are ever cached. */
function cacheable(res) {
  return (
    res.ok &&
    res.status === 200 &&
    !res.headers.get("Set-Cookie") &&
    !/no-store/i.test(res.headers.get("Cache-Control") || "")
  );
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

async function navigate(request) {
  try {
    return await withTimeout(fetch(request), NAV_TIMEOUT_MS);
  } catch (err) {
    const shell = await caches.match("/");
    if (shell) return shell;
    throw err;
  }
}

async function asset(event, request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (cacheable(res)) event.waitUntil(cache.put(request, res.clone()));
  return res;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  // Share target: the OS posts here; this never reaches the Worker. Works on an unstamped (dev) worker too.
  if (request.method === "POST" && new URL(request.url).pathname === "/share-target") {
    event.respondWith(receiveShare(request));
    return;
  }
  if (!STAMPED || killed) return;
  if (request.method !== "GET") return;
  if (request.headers.get("Upgrade")) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    event.respondWith(navigate(request));
  } else if (url.pathname.startsWith("/assets/") || PRECACHE.includes(url.pathname)) {
    event.respondWith(asset(event, request));
  }
});

// ---- Push ----

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Quiet hours (non-secret times kept by the app): the notification still shows, silently. */
function inQuietHours(q, now) {
  if (!q || !q.enabled) return false;
  let parts;
  try {
    const tz = q.tz && q.tz !== "auto" ? q.tz : undefined;
    parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now);
  } catch {
    return false;
  }
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  const day = WEEKDAYS.indexOf(get("weekday"));
  const minute = (Number(get("hour")) % 24) * 60 + Number(get("minute"));
  const days = Array.isArray(q.days) ? q.days : [0, 1, 2, 3, 4, 5, 6];
  if (q.start === q.end) return false;
  if (q.start < q.end) return days.includes(day) && minute >= q.start && minute < q.end;
  // A window across midnight belongs to the day it began.
  return (minute >= q.start && days.includes(day)) || (minute < q.end && days.includes((day + 6) % 7));
}

/** Ids only. Anything unknown (other version, wrong shape) gives a generic notification with no link. */
function parsePush(event) {
  let data = null;
  try {
    data = event.data ? event.data.json() : null;
  } catch {
    data = null;
  }
  if (!data || typeof data !== "object" || data.v !== 1) return null;
  if (data.k !== "m" && data.k !== "mention" && data.k !== "dm") return null;
  if (typeof data.c !== "string" || !ID_RE.test(data.c)) return null;
  const g = typeof data.g === "string" && ID_RE.test(data.g) ? data.g : null;
  return { kind: data.k, g, c: data.c, url: g ? "/?guild=" + g + "&channel=" + data.c : "/?room=" + data.c };
}

async function onPush(event) {
  // If Relay is open and visible, the app already shows its own alert.
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (windows.some((w) => w.visibilityState === "visible")) return;
  const push = parsePush(event);
  const strings = (await kvGet("strings")) || {};
  const prefs = (await kvGet("prefs")) || {};
  const quiet = await kvGet("quiet");
  const body = push && push.kind === "mention" ? strings.mention || "You were mentioned" : strings.message || "New message";
  await self.registration.showNotification(strings.title || "Relay", {
    body,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: push ? "relay:" + push.c : "relay:new-message",
    renotify: false,
    silent: inQuietHours(quiet, Date.now()),
    data: { url: push ? push.url : "/" },
  });
  // Badge: this worker counts pushes; the running app replaces it with the true unread total.
  const row = (await kvGet("badge")) || { k: "badge", n: 0 };
  const n = (Number(row.n) || 0) + 1;
  await kvPut({ k: "badge", n });
  const nav = self.navigator;
  if (prefs.appBadge !== false && nav && nav.setAppBadge) await nav.setAppBadge(n).catch(() => {});
}

self.addEventListener("push", (event) => event.waitUntil(onPush(event)));

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = event.notification.data && event.notification.data.url;
  // Only same-site links of the shape this worker builds itself.
  const url = typeof raw === "string" && /^\/\?(guild|room)=[0-9a-f-]{36}(&channel=[0-9a-f-]{36})?$/.test(raw) ? raw : "/";
  event.waitUntil(
    (async () => {
      await kvPut({ k: "badge", n: 0 });
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (existing) {
        // The page keeps the target until the app is unlocked, then opens it.
        existing.postMessage({ type: "NAVIGATE", url });
        return existing.focus();
      }
      return self.clients.openWindow(url);
    })(),
  );
});

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      let sub = event.newSubscription || null;
      if (!sub) {
        let key = event.oldSubscription && event.oldSubscription.options && event.oldSubscription.options.applicationServerKey;
        if (!key) {
          const res = await fetch("/api/push/key", { credentials: "same-origin" });
          const j = res.ok ? await res.json() : null;
          if (!j || !j.key) return;
          const b64 = j.key.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((j.key.length + 3) % 4);
          key = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        }
        sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }
      await fetch("/api/push/subscribe", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sub.toJSON()),
      });
    })(),
  );
});

// ---- Background Sync: one-shot flush of the ciphertext outbox ----

async function flushOutbox() {
  const who = await kvGet("uid");
  if (!who) return;
  const all = (await idb("outbox", "readonly", (s) => s.getAll()).catch(() => [])) || [];
  const mine = all.filter((i) => i.userId === who.v && i.state === "queued").sort((a, b) => a.createdAt - b.createdAt);
  let sentAny = false;
  for (let n = 0; n < mine.length; n++) {
    const item = mine[n];
    if (n > 0) await new Promise((r) => setTimeout(r, FLUSH_SPACING_MS));
    const res = await fetch("/api/guilds/" + item.guildId + "/channels/" + item.channelId + "/messages", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: item.body, epoch: item.epoch, clientId: item.clientId, replyTo: item.replyTo, mentions: item.mentions }),
    });
    if (res.ok) {
      await idb("outbox", "readwrite", (s) => s.delete(item.clientId));
      sentAny = true;
    } else if (res.status === 401) {
      break; // signed out: nothing more to do here
    } else if (res.status === 409) {
      continue; // the key changed: only the app can re-encrypt, it does so when opened
    } else if (res.status === 429 || res.status >= 500) {
      throw new Error("retry later"); // the browser schedules another sync
    } else {
      await idb("outbox", "readwrite", (s) => s.put({ ...item, state: "failed", error: "refused" }));
    }
  }
  if (sentAny) {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of windows) w.postMessage({ type: "OUTBOX_FLUSHED" });
  }
}

self.addEventListener("sync", (event) => {
  if (event.tag === "relay-outbox") event.waitUntil(flushOutbox());
});

// ---- Share target ----

async function purgeShares() {
  const rows = (await idb("share", "readonly", (s) => s.getAll()).catch(() => [])) || [];
  for (const r of rows) if (Date.now() - r.createdAt > SHARE_TTL_MS) await idb("share", "readwrite", (s) => s.delete(r.id)).catch(() => {});
}

/** Keeps the shared text and files in a temp store for 10 minutes, then sends the person to the app to pick a channel. */
async function receiveShare(request) {
  try {
    await purgeShares();
    const form = await request.formData();
    const text = (k) => (typeof form.get(k) === "string" ? String(form.get(k)).slice(0, 4000) : "");
    const files = form.getAll("files").filter((f) => typeof f !== "string").slice(0, 5).map((f) => ({ name: f.name, type: f.type, blob: f }));
    const id = crypto.randomUUID();
    await idb("share", "readwrite", (s) => s.put({ id, createdAt: Date.now(), title: text("title"), text: text("text"), url: text("url"), files }));
    return Response.redirect(new URL("/?share=" + id, self.location.origin).href, 303);
  } catch {
    return Response.redirect(new URL("/", self.location.origin).href, 303);
  }
}
