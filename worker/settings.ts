import {
  canWrite,
  checkBlobLimits,
  checkValue,
  getDef,
  MAX_BLOB_BYTES,
  MAX_PER_SCOPE_IDS,
  REGISTRY,
  type Rank,
  type Values,
} from "../shared/settings";
import { audit } from "./admin";
import { rateLimit, requireUser, type SessionUser } from "./auth";
import type { Env } from "./env";
import { readSiteSettings } from "./features";
import { HttpError, json, readJson } from "./http";
import { int, object, readBody, string } from "./schema";

/** Request bodies carry a blob of up to 16 KB plus JSON escaping and a few fields. */
const BODY_MAX_CHARS = 40_000;
const WRITES_PER_10_MIN = 60;

/**
 * Settings API.
 *   GET  /api/settings        -> { blob: string | null, version }   your own document
 *   PUT  /api/settings        { blob, version } -> { version } | 409 { error, blob, version }
 *   GET  /api/settings/app    -> { values }                         app-wide settings (any signed-in user)
 *   PUT  /api/settings/app    { set: { key: value } } -> { values } owner only (404 for everyone else)
 */
export async function routeSettings(request: Request, env: Env, url: URL): Promise<Response> {
  const p = url.pathname;
  const m = request.method;
  if (p === "/api/settings" && m === "GET") return getMine(request, env);
  if (p === "/api/settings" && m === "PUT") return putMine(request, env);
  if (p === "/api/settings/app" && m === "GET") return getApp(request, env);
  if (p === "/api/settings/app" && m === "PUT") return putApp(request, env);
  throw new HttpError(404, "Not found.");
}

// ---------------------------------------------------------------------------
// Your own document (opaque string, one row per user)
// ---------------------------------------------------------------------------

async function current(env: Env, userId: string) {
  return env.DB.prepare("SELECT blob, version FROM user_settings WHERE user_id = ?1")
    .bind(userId)
    .first<{ blob: string; version: number }>();
}

async function getMine(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  const row = await current(env, user.id);
  return json({ blob: row?.blob ?? null, version: row?.version ?? 0 });
}

async function putMine(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  await rateLimit(env, `settings:${user.id}`, WRITES_PER_10_MIN, 10 * 60 * 1000);
  const body = await readBody(
    request,
    object({ blob: string(BODY_MAX_CHARS, { raw: true, min: 1 }), version: int(0, Number.MAX_SAFE_INTEGER) }),
    BODY_MAX_CHARS + 200,
  );
  const fits = checkBlobLimits(body.blob);
  if (!fits.ok) {
    throw new HttpError(
      413,
      fits.problem === "bytes"
        ? `Settings are too large (the limit is ${MAX_BLOB_BYTES / 1024} KB).`
        : `Too many per-server or per-channel overrides (the limit is ${MAX_PER_SCOPE_IDS} each).`,
      "blob_too_large",
    );
  }
  const expected = body.version;
  const now = Date.now();

  const stmt =
    expected === 0
      ? env.DB.prepare(
          "INSERT INTO user_settings (user_id, blob, version, updated_at) VALUES (?1, ?2, 1, ?3) ON CONFLICT(user_id) DO NOTHING",
        ).bind(user.id, body.blob, now)
      : env.DB.prepare(
          "UPDATE user_settings SET blob = ?2, version = version + 1, updated_at = ?3 WHERE user_id = ?1 AND version = ?4",
        ).bind(user.id, body.blob, now, expected);
  const res = await stmt.run();
  if (res.meta.changes === 1) return json({ version: expected + 1 });

  // Another device wrote first: hand back its document so the client can merge and retry.
  const row = await current(env, user.id);
  return json(
    { error: "Settings changed on another device.", blob: row?.blob ?? null, version: row?.version ?? 0 },
    409,
  );
}

// ---------------------------------------------------------------------------
// App-wide settings (owner writes, everyone reads). Stored where the owner tools already keep them.
// ---------------------------------------------------------------------------

/** How each app-scope registry key maps onto the existing site_settings rows. */
const APP_STORE: Record<
  string,
  { row: string; read: (v: string | undefined) => boolean; write: (v: boolean) => string }
> = {
  registrationOpen: { row: "registration", read: (v) => v !== "closed", write: (v) => (v ? "open" : "closed") },
  maintenance: { row: "maintenance", read: (v) => v === "on", write: (v) => (v ? "on" : "off") },
};

function appKeys(): string[] {
  return REGISTRY.filter((d) => d.scopes.includes("app")).map((d) => d.key);
}

/** Rank of a signed-in user. Only the site owner (super admin) is "owner"; other admins are "admin". */
async function rankOf(env: Env, user: SessionUser): Promise<Rank> {
  if (user.role !== "admin") return "user";
  const row = await env.DB.prepare("SELECT super_admin FROM users WHERE id = ?1")
    .bind(user.id)
    .first<{ super_admin: number }>();
  return row?.super_admin === 1 ? "owner" : "admin";
}

async function readApp(env: Env): Promise<Values> {
  const { results } = await env.DB.prepare("SELECT key, value FROM site_settings").all<{
    key: string;
    value: string;
  }>();
  const rows = new Map(results.map((r) => [r.key, r.value]));
  const out: Values = {};
  for (const key of appKeys()) out[key] = APP_STORE[key].read(rows.get(APP_STORE[key].row));
  return out;
}

async function getApp(request: Request, env: Env): Promise<Response> {
  await requireUser(request, env);
  return json({ values: await readApp(env) });
}

async function putApp(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  // Not the owner: pretend the endpoint does not exist (same rule as the admin API).
  if ((await rankOf(env, user)) !== "owner") throw new HttpError(404, "Not found.");
  await rateLimit(env, `settings:${user.id}`, WRITES_PER_10_MIN, 10 * 60 * 1000);
  const body = await readJson<{ set?: unknown }>(request);
  if (!body.set || typeof body.set !== "object" || Array.isArray(body.set))
    throw new HttpError(400, "Invalid settings.");

  const changes: { key: string; value: boolean }[] = [];
  for (const [key, raw] of Object.entries(body.set)) {
    const def = getDef(key);
    if (!def) throw new HttpError(400, `Unknown setting: ${key.slice(0, 40)}`);
    if (!canWrite(key, "app", "owner").ok || !APP_STORE[key]) throw new HttpError(400, `Not an app setting: ${key}`);
    const checked = checkValue(def, raw);
    if (!checked.ok || typeof checked.value !== "boolean") throw new HttpError(400, `Invalid value for ${key}.`);
    changes.push({ key, value: checked.value });
  }
  if (changes.length === 0) throw new HttpError(400, "Nothing to change.");

  await env.DB.batch(
    changes.map((c) =>
      env.DB.prepare(
        "INSERT INTO site_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).bind(APP_STORE[c.key].row, APP_STORE[c.key].write(c.value)),
    ),
  );
  await readSiteSettings(env, true); // drop the 5 s maintenance cache
  await audit(env, user, "settings.app", null, changes.map((c) => `${c.key}=${c.value}`).join("; "));
  return json({ values: await readApp(env) });
}
