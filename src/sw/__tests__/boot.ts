import { readFileSync } from "node:fs";
import vm from "node:vm";
import { vi } from "vitest";

export const SOURCE = readFileSync("public/sw.js", "utf8");
export const stamp = (src: string) =>
  src
    .replace(/"__BUILD_ID__"/, '"202612221530"')
    .replace(/"__CACHE_ID__"/, '"abc123"')
    .replace(/\[\/\*PRECACHE\*\/\]/, '["/","/assets/app-1.js","/icon-192.png"]');

type Handler = (e: any) => void;
export const res = (body = "x", init: { status?: number; headers?: Record<string, string> } = {}) =>
  new Response(body, { status: init.status ?? 200, headers: init.headers });

interface BootOpts {
  source?: string;
  fetchImpl?: (req: Request) => Promise<Response>;
  /** Extra worker globals and fakes (indexedDB, navigator, clients, registration). */
  globals?: Record<string, unknown>;
  windows?: { url: string; visibilityState: string; focus: () => unknown; postMessage: (m: unknown) => void }[];
  openWindow?: (url: string) => unknown;
  shown?: { title: string; options: Record<string, unknown> }[];
  /** Tags of notifications the worker closed. */
  closed?: string[];
}

export function boot(opts: BootOpts = {}) {
  const handlers: Record<string, Handler> = {};
  const stores = new Map<string, Map<string, Response>>();
  const key = (r: Request | string) => new URL(typeof r === "string" ? r : r.url, "https://relay.test").href;
  const cache = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name)!;
    return {
      addAll: async (urls: string[]) => {
        for (const u of urls) m.set(key(u), await self.fetch(new Request(key(u))));
      },
      put: async (r: Request | string, v: Response) => void m.set(key(r), v),
      match: async (r: Request | string) => m.get(key(r))?.clone(),
    };
  };
  const caches = {
    open: async (n: string) => cache(n),
    keys: async () => [...stores.keys()],
    delete: async (n: string) => stores.delete(n),
    match: async (r: Request | string) => {
      for (const m of stores.values()) if (m.has(key(r))) return m.get(key(r))!.clone();
      return undefined;
    },
  };
  const calls = { skipWaiting: 0, claim: 0, unregister: 0 };
  const posted: unknown[] = [];
  const self: any = {
    addEventListener: (t: string, h: Handler) => (handlers[t] = h),
    location: new URL("https://relay.test/sw.js"),
    skipWaiting: async () => void calls.skipWaiting++,
    clients: {
      claim: async () => void calls.claim++,
      matchAll: async () => opts.windows ?? [],
      openWindow: async (u: string) => opts.openWindow?.(u),
    },
    registration: {
      unregister: async () => void calls.unregister++,
      getNotifications: async (f: { tag: string }) => [{ close: () => void opts.closed?.push(f.tag) }],
      showNotification: async (title: string, options: Record<string, unknown>) =>
        void opts.shown?.push({ title, options }),
    },
    ...(opts.globals ?? {}),
    caches,
    fetch: opts.fetchImpl ?? (async (r: Request) => res(`body:${new URL(r.url).pathname}`)),
  };
  self.self = self;
  vm.runInNewContext(opts.source ?? stamp(SOURCE), {
    self,
    caches,
    fetch: (r: Request | string, init?: RequestInit) =>
      self.fetch(typeof r === "string" ? new Request(new URL(r, "https://relay.test"), init) : r),
    URL,
    Request,
    Response,
    Promise,
    setTimeout,
    clearTimeout,
    JSON,
    console,
    Intl,
    Date,
    Uint8Array,
    atob,
    FormData,
    crypto,
    Headers,
    ...(opts.globals ?? {}),
  });
  const waits: Promise<unknown>[] = [];
  const ev = (extra: object) => ({
    waitUntil: (p: Promise<unknown>) => void waits.push(p),
    ...extra,
  });
  const fetchEv = (req: Request) => {
    let out: Promise<Response> | undefined;
    const e = ev({ request: req, respondWith: (p: Promise<Response>) => void (out = Promise.resolve(p)) });
    handlers.fetch!(e);
    return out;
  };
  const message = async (data: unknown) => {
    const reply = vi.fn();
    handlers.message!(
      ev({ data, ports: [{ postMessage: reply }], source: { postMessage: (m: unknown) => posted.push(m) } }),
    );
    await Promise.all(waits);
    return { reply, posted };
  };
  return { handlers, stores, calls, self, ev, waits, fetchEv, message, posted };
}
