import {
  encodePushPayload,
  PUSH_FAIL_LIMIT,
  PUSH_FANOUT_CAP,
  PUSH_IN_FLIGHT,
  PUSH_LABEL_MAX,
  PUSH_MAX_DEVICES,
  PUSH_STALE_DAYS,
  PUSH_TIMEOUT_MS,
  PUSH_TTL_SECONDS,
  type PushPayload,
} from "../shared/push";
import { rateLimit, requireUser } from "./auth";
import type { Env } from "./env";
import { HttpError, json, readJson } from "./http";
import { marks, sql } from "./sql";
import { b64u, encryptPush, fromB64u } from "./webpush-crypto";

/**
 * Web push (Phase 9): VAPID (RFC 8292) and encrypted payloads (RFC 8291, worker/webpush-crypto.ts). The payload is
 * ids plus a mention flag, never text or names; even those are hidden from the push service by the encryption.
 * Sends are bounded: at most 25 per call, 6 in flight, 3 s each, a push service that says 429/5xx is skipped for a
 * while, and nothing is written to D1 per push (only failures, in one batch).
 *
 * Push is optional: set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY with
 * `wrangler secret put` (generate them with `node scripts/vapid-keys.mjs`).
 */

const enc = new TextEncoder();

export const pushConfigured = (env: Env): boolean => !!env.VAPID_PUBLIC_KEY && !!env.VAPID_PRIVATE_KEY;

const signingKeys = new Map<string, Promise<CryptoKey>>();

function vapidKey(env: Env): Promise<CryptoKey> {
  const id = env.VAPID_PUBLIC_KEY! + env.VAPID_PRIVATE_KEY!;
  let key = signingKeys.get(id);
  if (!key) {
    key = (async () => {
      const pub = fromB64u(env.VAPID_PUBLIC_KEY!);
      if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID_PUBLIC_KEY must be an uncompressed P-256 point");
      const jwk: JsonWebKey = {
        kty: "EC",
        crv: "P-256",
        x: b64u(pub.slice(1, 33)),
        y: b64u(pub.slice(33, 65)),
        d: env.VAPID_PRIVATE_KEY!,
        ext: false,
      };
      return crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    })();
    signingKeys.set(id, key);
  }
  return key;
}

/** The signed token per push-service origin: valid 12 h, reused for 6 h (R2). */
const tokens = new Map<string, { header: string; until: number }>();
async function vapidHeader(env: Env, endpoint: string): Promise<string> {
  const aud = new URL(endpoint).origin;
  const cacheKey = aud + env.VAPID_PUBLIC_KEY;
  const hit = tokens.get(cacheKey);
  if (hit && hit.until > Date.now()) return hit.header;
  const header = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = b64u(
    enc.encode(
      JSON.stringify({
        aud,
        exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
        sub: env.VAPID_SUBJECT || "https://relay-chat.bunbunchat.workers.dev",
      }),
    ),
  );
  const unsigned = `${header}.${payload}`;
  // WebCrypto returns the raw r||s signature, which is exactly what JWS ES256 expects.
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await vapidKey(env), enc.encode(unsigned)),
  );
  const value = `vapid t=${unsigned}.${b64u(sig)}, k=${env.VAPID_PUBLIC_KEY}`;
  if (tokens.size > 20) tokens.clear();
  tokens.set(cacheKey, { header: value, until: Date.now() + 6 * 60 * 60 * 1000 });
  return value;
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}
export interface PushOpts {
  /** 22-character `Topic` (see pushTopic): the push service collapses queued duplicates. */
  topic?: string;
  /** Mentions and direct messages are "high", the rest "normal" (R13). */
  urgency?: "normal" | "high";
}
export interface PushStats {
  sent: number;
  /** Over the cap of 25 or the push service is backed off. */
  dropped: number;
  /** Subscriptions the push service says are gone (404/410): deleted. */
  dead: number;
  /** Refused with 400/401/403 or unusable keys: counted, deleted at 5. */
  failed: number;
}

/** Push services that answered 429 or 5xx: skipped until the time (ms). In memory only. */
const backoff = new Map<string, number>();
/** Test hook. */
export function resetPushState(): void {
  backoff.clear();
  tokens.clear();
}

async function sendOne(
  env: Env,
  t: PushTarget,
  body: Uint8Array,
  headers: Record<string, string>,
): Promise<"sent" | "dead" | "failed" | "dropped"> {
  const origin = new URL(t.endpoint).origin;
  if ((backoff.get(origin) ?? 0) > Date.now()) return "dropped";
  let encrypted: Uint8Array;
  try {
    encrypted = await encryptPush({ plaintext: body, uaPublic: fromB64u(t.p256dh), authSecret: fromB64u(t.auth) });
  } catch {
    // Unusable keys are this subscription's fault: counted, deleted at 5.
    return "failed";
  }
  try {
    const res = await fetch(t.endpoint, {
      method: "POST",
      headers: { ...headers, Authorization: await vapidHeader(env, t.endpoint) },
      body: encrypted,
      redirect: "manual",
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    if (res.ok) return "sent";
    if (res.status === 404 || res.status === 410) return "dead";
    if (res.status === 401 || res.status === 403) {
      // Our VAPID key or subject is refused (or the service blocks us): every subscription would fail the same way.
      // A service-level fault: back the origin off, never count it against the subscription.
      backoff.set(origin, Date.now() + 5 * 60 * 1000);
      return "dropped";
    }
    if (res.status >= 300 && res.status < 400) return "failed"; // never follow a redirect with the VAPID header
    if (res.status === 429 || res.status >= 500) {
      const wait = Number(res.headers.get("Retry-After"));
      backoff.set(origin, Date.now() + (Number.isFinite(wait) && wait > 0 ? Math.min(wait, 600) : 60) * 1000);
      return "dropped";
    }
    return "failed";
  } catch (err) {
    // Timeouts and network errors: not the subscription's fault, not counted against it.
    console.error("push failed", err instanceof Error ? err.name : err);
    return "dropped";
  }
}

/**
 * Sends one encrypted payload to the given devices (callers order them by priority, the first 25 are used).
 * Only failures touch D1, in one batch after the sends.
 */
export async function sendPush(
  env: Env,
  targets: PushTarget[],
  payload: PushPayload,
  opts: PushOpts = {},
): Promise<PushStats> {
  const stats: PushStats = { sent: 0, dropped: 0, dead: 0, failed: 0 };
  if (!pushConfigured(env) || targets.length === 0) return stats;
  const used = targets.slice(0, PUSH_FANOUT_CAP);
  stats.dropped += targets.length - used.length;
  const body = encodePushPayload(payload);
  const headers: Record<string, string> = {
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    TTL: String(PUSH_TTL_SECONDS),
    Urgency: opts.urgency ?? "normal",
    ...(opts.topic ? { Topic: opts.topic } : {}),
  };
  const dead: string[] = [];
  const failed: string[] = [];
  for (let i = 0; i < used.length; i += PUSH_IN_FLIGHT) {
    const chunk = used.slice(i, i + PUSH_IN_FLIGHT);
    const out = await Promise.all(chunk.map((t) => sendOne(env, t, body, headers)));
    out.forEach((r, j) => {
      if (r === "sent") stats.sent++;
      else if (r === "dropped") stats.dropped++;
      else if (r === "dead") {
        stats.dead++;
        dead.push(chunk[j].endpoint);
      } else {
        stats.failed++;
        failed.push(chunk[j].endpoint);
      }
    });
  }
  const statements: D1PreparedStatement[] = [];
  for (const e of dead) statements.push(env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?1").bind(e));
  for (const e of failed)
    statements.push(
      env.DB.prepare("UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE endpoint = ?1").bind(e),
    );
  if (failed.length)
    statements.push(
      env.DB.prepare(
        sql`DELETE FROM push_subscriptions WHERE fail_count >= ?1 AND endpoint IN (${marks(failed.length, 2)})`,
      ).bind(PUSH_FAIL_LIMIT, ...failed),
    );
  if (statements.length)
    await env.DB.batch(statements).catch((err) =>
      console.error("push cleanup failed", err instanceof Error ? err.name : "error"),
    );
  return stats;
}

export interface PushDevice extends PushTarget {
  userId: string;
}

/** Every device of the given users: one D1 query. */
export async function loadDevices(env: Env, userIds: string[]): Promise<PushDevice[]> {
  if (userIds.length === 0) return [];
  const { results } = await env.DB.prepare(
    sql`SELECT user_id AS userId, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id IN (${marks(userIds.length)}) ORDER BY last_seen DESC`,
  )
    .bind(...userIds)
    .all<PushDevice>();
  return results;
}

/** Legacy chats (DMs, groups): everything the user has, then `sendPush`. */
export async function pushToUsers(
  env: Env,
  userIds: string[],
  payload: PushPayload,
  opts: PushOpts = {},
): Promise<PushStats> {
  if (!pushConfigured(env) || userIds.length === 0) return { sent: 0, dropped: 0, dead: 0, failed: 0 };
  return sendPush(env, await loadDevices(env, userIds), payload, opts);
}

/** The 03:00 cron: devices not seen for 45 days go (R15). */
export async function prunePush(env: Env, now = Date.now()): Promise<number> {
  const r = await env.DB.prepare("DELETE FROM push_subscriptions WHERE last_seen < ?1")
    .bind(now - PUSH_STALE_DAYS * 86_400_000)
    .run();
  return r.meta.changes ?? 0;
}

async function deviceId(endpoint: string): Promise<string> {
  return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(endpoint))).slice(0, 16));
}

/** Push endpoints are only allowed on the well-known browser push services. */
function allowedEndpoint(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
    const h = u.hostname;
    return (
      h === "fcm.googleapis.com" ||
      h.endsWith(".push.services.mozilla.com") ||
      h.endsWith(".notify.windows.com") ||
      h === "web.push.apple.com" ||
      h.endsWith(".push.apple.com")
    );
  } catch {
    return false;
  }
}

/** Real keys only: a valid uncompressed P-256 point and a 16-byte auth secret. */
async function validKeys(p256dh: string, auth: string): Promise<boolean> {
  try {
    const pub = fromB64u(p256dh);
    if (pub.length !== 65 || pub[0] !== 4 || fromB64u(auth).length !== 16) return false;
    await crypto.subtle.importKey("raw", pub, { name: "ECDH", namedCurve: "P-256" }, false, []);
    return true;
  } catch {
    return false;
  }
}

export async function routePush(request: Request, env: Env, url: URL): Promise<Response> {
  const p = url.pathname;
  const m = request.method;
  if (p === "/api/push/key" && m === "GET") {
    await requireUser(request, env);
    return json({ key: pushConfigured(env) ? env.VAPID_PUBLIC_KEY : null });
  }
  const me = await requireUser(request, env);
  if (p === "/api/push/subscribe" && m === "POST") {
    if (!pushConfigured(env)) throw new HttpError(503, "Push notifications aren't set up on this server.");
    const body = await readJson<{ endpoint?: unknown; label?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }>(
      request,
    );
    const endpoint = typeof body.endpoint === "string" ? body.endpoint : "";
    const p256dh = typeof body.keys?.p256dh === "string" ? body.keys.p256dh : "";
    const auth = typeof body.keys?.auth === "string" ? body.keys.auth : "";
    if (body.label !== undefined && (typeof body.label !== "string" || body.label.length > PUSH_LABEL_MAX))
      throw new HttpError(400, "Invalid device name.");
    const label = typeof body.label === "string" ? body.label.trim() : "";
    if (
      !allowedEndpoint(endpoint) ||
      endpoint.length > 1000 ||
      !p256dh ||
      !auth ||
      p256dh.length > 200 ||
      auth.length > 100
    ) {
      throw new HttpError(400, "Invalid push subscription.");
    }
    if (!(await validKeys(p256dh, auth))) throw new HttpError(400, "Invalid push subscription.");
    const existing = await env.DB.prepare(
      "SELECT user_id AS userId, p256dh, auth, label FROM push_subscriptions WHERE endpoint = ?1",
    )
      .bind(endpoint)
      .first<{ userId: string; p256dh: string; auth: string; label: string }>();
    // The same device saying the same thing again writes nothing.
    if (
      existing &&
      existing.userId === me.id &&
      existing.p256dh === p256dh &&
      existing.auth === auth &&
      (!label || label === existing.label)
    )
      return json({ ok: true, id: await deviceId(endpoint) });
    await rateLimit(env, `push-sub:${me.id}`, 15, 60 * 60 * 1000);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?1")
      .bind(me.id)
      .first<{ n: number }>();
    // Re-subscribing a device the person already has never evicts another one.
    if (!(existing && existing.userId === me.id) && (count?.n ?? 0) >= PUSH_MAX_DEVICES) {
      // Keep the 9 newest devices.
      await env.DB.prepare(
        "DELETE FROM push_subscriptions WHERE user_id = ?1 AND endpoint NOT IN (SELECT endpoint FROM push_subscriptions WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 9)",
      )
        .bind(me.id)
        .run();
    }
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at, last_seen, label) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
         last_seen = excluded.last_seen, fail_count = 0, label = CASE WHEN excluded.label <> '' THEN excluded.label ELSE label END`,
    )
      .bind(endpoint, me.id, p256dh, auth, now, label)
      .run();
    return json({ ok: true, id: await deviceId(endpoint) });
  }
  if (p === "/api/push/unsubscribe" && m === "POST") {
    const body = await readJson<{ endpoint?: unknown }>(request);
    if (typeof body.endpoint === "string") {
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?1 AND user_id = ?2")
        .bind(body.endpoint, me.id)
        .run();
    }
    return json({ ok: true });
  }
  if (p === "/api/push/refresh" && m === "POST") {
    await rateLimit(env, `push-refresh:${me.id}`, 20, 60 * 60 * 1000);
    const body = await readJson<{ endpoint?: unknown }>(request);
    const endpoint = typeof body.endpoint === "string" ? body.endpoint : "";
    const row = await env.DB.prepare(
      "SELECT last_seen AS lastSeen FROM push_subscriptions WHERE endpoint = ?1 AND user_id = ?2",
    )
      .bind(endpoint, me.id)
      .first<{ lastSeen: number }>();
    if (!row) throw new HttpError(404, "Not found.");
    const now = Date.now();
    // At most one write a day per device.
    if (now - row.lastSeen < 86_400_000) return json({ ok: true, refreshed: false });
    await env.DB.prepare("UPDATE push_subscriptions SET last_seen = ?1, fail_count = 0 WHERE endpoint = ?2")
      .bind(now, endpoint)
      .run();
    return json({ ok: true, refreshed: true });
  }
  if (p === "/api/push/devices" && m === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT endpoint, label, created_at AS createdAt, last_seen AS lastSeen FROM push_subscriptions WHERE user_id = ?1 ORDER BY created_at DESC",
    )
      .bind(me.id)
      .all<{ endpoint: string; label: string; createdAt: number; lastSeen: number }>();
    return json({
      devices: await Promise.all(
        results.map(async (r) => ({
          id: await deviceId(r.endpoint),
          label: r.label,
          service: new URL(r.endpoint).hostname,
          createdAt: r.createdAt,
          lastSeen: r.lastSeen,
        })),
      ),
    });
  }
  const dev = p.match(/^\/api\/push\/devices\/([A-Za-z0-9_-]{22})$/);
  if (dev && m === "DELETE") {
    const { results } = await env.DB.prepare("SELECT endpoint FROM push_subscriptions WHERE user_id = ?1")
      .bind(me.id)
      .all<{ endpoint: string }>();
    for (const r of results) {
      if ((await deviceId(r.endpoint)) !== dev[1]) continue;
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?1 AND user_id = ?2")
        .bind(r.endpoint, me.id)
        .run();
      return json({ ok: true });
    }
    throw new HttpError(404, "Not found.");
  }
  throw new HttpError(404, "Not found.");
}
