// Relay service worker: installable app shell, update-safe caching, and push notifications.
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
  if (!STAMPED || killed) return;
  const request = event.request;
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

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      // If Relay is open and visible, the app already shows its own alert.
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (windows.some((w) => w.visibilityState === "visible")) return;
      await self.registration.showNotification("Relay", {
        body: "You have a new message",
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        tag: "relay:new-message",
        renotify: true,
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (existing) return existing.focus();
      return self.clients.openWindow("/");
    })(),
  );
});
