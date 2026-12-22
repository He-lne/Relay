/**
 * "Copy diagnostics" and the storage inspector (lazy: only the settings tools import this).
 * Diagnostics contain: app version, browser family + major version, device class, feature-support flags, the voice
 * egress level and the interface language. They never contain content, keys, tokens, usernames or ids; `redact` is a
 * second line of defence that scrubs anything shaped like one even if a future field leaks it.
 */

declare const __APP_VERSION__: string | undefined;
export const appVersion = (): string => (typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev");

export type EgressLevel = "ok" | "warn" | "critical" | "unknown";

export interface DiagnosticsInput {
  appVersion: string;
  userAgent: string;
  language: string;
  features: Record<string, boolean>;
  egress?: string;
}

/** "Chrome 131", "Firefox 133", ... Only the family and major version: the full UA string is a fingerprint. */
export function browserFamily(ua: string): string {
  const pick = (re: RegExp, name: string) => {
    const m = re.exec(ua);
    return m ? `${name} ${m[1]}` : null;
  };
  return (
    pick(/\bEdg(?:e|A|iOS)?\/(\d+)/, "Edge") ??
    pick(/\bOPR\/(\d+)/, "Opera") ??
    pick(/\bFirefox\/(\d+)/, "Firefox") ??
    pick(/\b(?:Chrome|CriOS)\/(\d+)/, "Chrome") ??
    pick(/\bVersion\/(\d+)[^]*Safari\//, "Safari") ??
    "Other"
  );
}

export const deviceClass = (ua: string): "mobile" | "desktop" =>
  /\b(Mobi|Android|iPhone|iPad)/i.test(ua) ? "mobile" : "desktop";

/** UUIDs, emails, @names, long token-like runs, and URLs are replaced; this runs over the whole report. */
export function redact(text: string): string {
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "[id]")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/(^|[^\w])@\w{2,}/g, "$1[name]")
    .replace(/[A-Za-z0-9_\-+/=]{32,}/g, "[token]");
}

const KNOWN_EGRESS = new Set(["ok", "warn", "critical"]);

export function buildDiagnostics(input: DiagnosticsInput): string {
  const features = Object.fromEntries(
    Object.entries(input.features)
      .filter(([k]) => /^[A-Za-z]{1,32}$/.test(k))
      .map(([k, v]) => [k, v === true]),
  );
  const report = {
    app: "Relay",
    version: /^[\w.+-]{1,24}$/.test(input.appVersion) ? input.appVersion : "unknown",
    browser: browserFamily(input.userAgent),
    device: deviceClass(input.userAgent),
    language: /^[a-z]{2,3}$/i.test(input.language.slice(0, 2)) ? input.language.slice(0, 2).toLowerCase() : "und",
    features,
    voiceEgress: input.egress && KNOWN_EGRESS.has(input.egress) ? input.egress : "unknown",
  };
  return redact(JSON.stringify(report, null, 2));
}

/** Reads what this browser supports (booleans only). */
export function detectFeatures(g: typeof globalThis = globalThis): Record<string, boolean> {
  const nav = (g as unknown as { navigator?: Record<string, unknown> }).navigator ?? {};
  const has = (k: string) => k in g;
  return {
    serviceWorker: "serviceWorker" in nav,
    webCrypto: has("crypto") && typeof (g as { crypto?: { subtle?: unknown } }).crypto?.subtle === "object",
    indexedDB: has("indexedDB"),
    webRTC: has("RTCPeerConnection"),
    mediaDevices: "mediaDevices" in nav,
    webAuthn: has("PublicKeyCredential"),
    notifications: has("Notification"),
    pushManager: has("PushManager"),
    clipboard: "clipboard" in nav,
    storageEstimate: "storage" in nav,
    intlSupportedValuesOf: typeof Intl !== "undefined" && "supportedValuesOf" in Intl,
    segmenter: typeof Intl !== "undefined" && "Segmenter" in Intl,
  };
}

/** Collects the report for this browser. `egress` is the voice level when the caller knows it. */
export function collectDiagnostics(egress?: string): string {
  return buildDiagnostics({
    appVersion: appVersion(),
    userAgent: navigator.userAgent,
    language: document.documentElement.lang || navigator.language || "und",
    features: detectFeatures(),
    egress,
  });
}

// ---------------------------------------------------------------------------
// Storage inspector
// ---------------------------------------------------------------------------

export interface StorageRow {
  /** Key with any id-shaped part replaced, so a screenshot does not show account ids. */
  name: string;
  bytes: number;
}

/** UTF-16 bytes of key + value, biggest first. */
export function localStorageRows(store: Pick<Storage, "length" | "key" | "getItem"> = localStorage): StorageRow[] {
  const rows: StorageRow[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k === null) continue;
    const v = store.getItem(k) ?? "";
    rows.push({ name: redact(k), bytes: (k.length + v.length) * 2 });
  }
  return rows.sort((a, b) => b.bytes - a.bytes);
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    return e ? { usage: e.usage ?? 0, quota: e.quota ?? 0 } : null;
  } catch {
    return null;
  }
}

/** Search index, drafts (direct and server), and Cache Storage. Never touches keys, passcode or settings. */
export async function clearLocalCaches(): Promise<void> {
  const [{ wipeSearchIndex }, { clearAllDrafts }, { clearGuildDrafts }] = await Promise.all([
    import("./guilds/searchIndex"),
    import("./drafts"),
    import("./guilds/guildDraftsStore"),
  ]);
  await wipeSearchIndex();
  clearAllDrafts();
  clearGuildDrafts();
  try {
    if (typeof caches !== "undefined") for (const k of await caches.keys()) await caches.delete(k);
  } catch {
    /* Cache Storage unavailable: nothing to clear */
  }
}

export const formatBytes = (n: number): string =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
