import { KDF, type KeyBundle, type SaltResponse } from "../shared/types/authV2";
import { createSession, loadMe, rateLimit, requireUser, sessionCookie } from "./auth";
import type { Env } from "./env";
import { readSiteSettings } from "./features";
import { clientIp, HttpError, json, readJson } from "./http";
import { describeDevice, describeLocation, finishSecondFactor, startLogin } from "./security";
import { isUniqueViolation, validDisplayName, validUsername } from "./validate";

/**
 * Login v2. The browser derives `authKey` (32 bytes) from the password with Argon2id and sends only that.
 * The server stores HMAC-SHA256(pepper, authKey): the pepper is a per-deployment random secret that lives
 * in the Worker secret `PEPPER` (wrangler secret put PEPPER) and never leaves the Worker. Only with MODE=test or
 * MODE=dev (local .dev.vars) may a random pepper live in D1 (`app_secrets`) instead; a deployed Worker without
 * PEPPER fails closed (500) rather than hashing with a secret stored next to the hashes. authKey already has 256 bits of entropy, so a fast
 * keyed hash is enough and costs almost no Worker CPU (no PBKDF2 here).
 */

const FIFTEEN_MIN = 15 * 60 * 1000;
const enc = new TextEncoder();

// ---------- base64url (canonical, no padding) ----------

const B64URL = /^[A-Za-z0-9_-]*$/;

export function toB64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Decodes canonical base64url only; anything else (padding, wrong alphabet, odd length) is null. */
export function fromB64Url(s: unknown, maxBytes = 4096): Uint8Array | null {
  if (typeof s !== "string" || s.length === 0 || s.length > Math.ceil((maxBytes * 4) / 3) || !B64URL.test(s))
    return null;
  if (s.length % 4 === 1) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return toB64Url(bytes) === s ? bytes : null;
  } catch {
    return null;
  }
}

/** A base64url string of exactly `bytes` bytes, or a 400. */
function fixed(value: unknown, bytes: number, what: string): Uint8Array {
  const decoded = fromB64Url(value, bytes);
  if (!decoded || decoded.byteLength !== bytes) throw new HttpError(400, `Invalid ${what}.`);
  return decoded;
}

/** Rejects unknown fields so the contract cannot silently grow. */
export function onlyKeys(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "Invalid request.");
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw new HttpError(400, "Invalid request.");
  return body as Record<string, unknown>;
}

// ---------- pepper + hashing ----------

let pepperKey: Promise<CryptoKey> | null = null;

/** Where the pepper comes from: the Worker secret, or (MODE test/dev only) the local database. Anything else is an error. */
export function pepperSource(env: Pick<Env, "PEPPER" | "MODE">): "secret" | "database" {
  if (env.PEPPER !== undefined) {
    if (env.PEPPER.length < 32) throw new Error("PEPPER is too short (use: openssl rand -base64 32)");
    return "secret";
  }
  if (env.MODE !== "test" && env.MODE !== "dev") throw new Error("PEPPER secret is not set");
  return "database";
}

async function loadPepper(env: Env): Promise<CryptoKey> {
  if (pepperSource(env) === "secret") {
    const raw = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(env.PEPPER!)));
    return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  }
  // INSERT OR IGNORE then SELECT: two Worker instances racing on first use agree on the stored value.
  await env.DB.prepare("INSERT OR IGNORE INTO app_secrets (name, value) VALUES ('login_pepper', ?1)")
    .bind(toB64Url(crypto.getRandomValues(new Uint8Array(32))))
    .run();
  const row = await env.DB.prepare("SELECT value FROM app_secrets WHERE name = 'login_pepper'").first<{
    value: string;
  }>();
  const raw = fromB64Url(row?.value, 64);
  if (!raw) throw new Error("login pepper missing");
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

function pepper(env: Env): Promise<CryptoKey> {
  pepperKey ??= loadPepper(env).catch((err: unknown) => {
    pepperKey = null;
    throw err;
  });
  return pepperKey;
}

/** AES-GCM key for secrets stored in D1 (TOTP): derived from the pepper, so a D1 dump alone cannot read them. */
async function sealKey(env: Env): Promise<CryptoKey> {
  const raw = await hmac(env, "seal-v1", enc.encode("totp"));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** "v1.<iv><ciphertext>" (base64url). */
export async function sealSecret(env: Env, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealKey(env), enc.encode(plain)),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return `v1.${toB64Url(out)}`;
}

/** Reads a sealed value; a value without the prefix is a pre-sealing plaintext and is returned as is. */
export async function openSecret(env: Env, stored: string): Promise<string> {
  if (!stored.startsWith("v1.")) return stored;
  const raw = fromB64Url(stored.slice(3), 256);
  if (!raw || raw.length < 29) throw new Error("sealed value is damaged");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: raw.slice(0, 12) },
    await sealKey(env),
    raw.slice(12),
  );
  return new TextDecoder().decode(plain);
}

async function hmac(env: Env, label: string, data: Uint8Array): Promise<Uint8Array> {
  const prefix = enc.encode(`${label}:`);
  const msg = new Uint8Array(prefix.length + data.length);
  msg.set(prefix);
  msg.set(data, prefix.length);
  return new Uint8Array(await crypto.subtle.sign("HMAC", await pepper(env), msg));
}

const hashAuthKey = async (env: Env, authKey: Uint8Array) => toB64Url(await hmac(env, "auth", authKey));

/** Stable fake salt for names that do not exist, so GET /salt cannot be used to find accounts. */
async function fakeSalt(env: Env, username: string): Promise<string> {
  return toB64Url((await hmac(env, "salt", enc.encode(username.toLowerCase()))).slice(0, KDF.saltBytes));
}

/** Constant-time check of an authKey against a stored hash; `stored` null means "unknown user": same work, always false. */
async function checkAuthKey(env: Env, authKey: Uint8Array, stored: string | null): Promise<boolean> {
  const actual = enc.encode(await hashAuthKey(env, authKey));
  const usable = stored !== null && stored.length === actual.length;
  // The unknown-user path compares against a zero decoy of the same length, so the work is identical.
  const target = usable ? enc.encode(stored) : new Uint8Array(actual.length);
  return crypto.subtle.timingSafeEqual(actual, target) && usable;
}

/** Re-authentication for sensitive actions (2FA changes, account deletion): the caller's current authKey. */
export async function requireAuthKey(env: Env, userId: string, raw: unknown): Promise<void> {
  const authKey = fromB64Url(raw, KDF.authKeyBytes);
  const row = await env.DB.prepare("SELECT auth_hash FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ auth_hash: string }>();
  const ok = authKey?.byteLength === KDF.authKeyBytes && (await checkAuthKey(env, authKey, row?.auth_hash ?? null));
  if (!ok) throw new HttpError(400, "Your password is incorrect.");
}

// ---------- key bundle ----------

const WRAPPED_MAX = 1024;

/** A sealed blob: iv (12) + ciphertext with at least a GCM tag (16), bounded. */
export function parseWrapped(v: unknown): string {
  const bytes = fromB64Url(v, WRAPPED_MAX);
  if (!bytes || bytes.byteLength < 28) throw new HttpError(400, "Invalid keys.");
  return v as string;
}

export function parseKeyBundle(raw: unknown): KeyBundle {
  const k = onlyKeys(raw, ["x25519", "ed25519", "wrapped", "recoveryWrapped"]);
  fixed(k.x25519, 32, "keys");
  fixed(k.ed25519, 32, "keys");
  return {
    x25519: k.x25519 as string,
    ed25519: k.ed25519 as string,
    wrapped: parseWrapped(k.wrapped),
    recoveryWrapped: parseWrapped(k.recoveryWrapped),
  };
}

export async function loadKeyBundle(env: Env, userId: string): Promise<KeyBundle | null> {
  const row = await env.DB.prepare(
    "SELECT x25519, ed25519, wrapped, recovery_wrapped FROM user_keys WHERE user_id = ?1",
  )
    .bind(userId)
    .first<{ x25519: string; ed25519: string; wrapped: string; recovery_wrapped: string }>();
  return row
    ? { x25519: row.x25519, ed25519: row.ed25519, wrapped: row.wrapped, recoveryWrapped: row.recovery_wrapped }
    : null;
}

/** Statements that store a user's credentials; shared by sign-up, admin-created accounts and admin reset. */
export interface Credentials {
  authKey: Uint8Array;
  salt: string;
  keys: KeyBundle;
}

export function parseCredentials(body: Record<string, unknown>): Credentials {
  const authKey = fixed(body.authKey, KDF.authKeyBytes, "password key");
  fixed(body.salt, KDF.saltBytes, "salt");
  return { authKey, salt: body.salt as string, keys: parseKeyBundle(body.keys) };
}

export function saveKeysStatement(env: Env, userId: string, keys: KeyBundle): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO user_keys (user_id, x25519, ed25519, wrapped, recovery_wrapped, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(user_id) DO UPDATE SET x25519 = ?2, ed25519 = ?3, wrapped = ?4, recovery_wrapped = ?5, updated_at = ?6`,
  ).bind(userId, keys.x25519, keys.ed25519, keys.wrapped, keys.recoveryWrapped, Date.now());
}

export async function authHashFor(env: Env, authKey: Uint8Array): Promise<string> {
  return hashAuthKey(env, authKey);
}

// ---------- routes ----------

export async function routeAuthV2(request: Request, env: Env, url: URL): Promise<Response | null> {
  const p = url.pathname;
  const m = request.method;
  if (p === "/api/auth/salt" && m === "GET") return salt(request, env, url);
  if (p === "/api/auth/register" && m === "POST") return register(request, env);
  if (p === "/api/auth/login" && m === "POST") return login(request, env);
  let match: RegExpMatchArray | null;
  if ((match = p.match(/^\/api\/keys\/([A-Za-z0-9_]{1,64})$/)) && m === "GET")
    return publicKeys(request, env, match[1]);
  if (p === "/api/account/keys" && m === "GET") return ownKeys(request, env);
  return null;
}

async function salt(request: Request, env: Env, url: URL): Promise<Response> {
  await rateLimit(env, `salt-ip:${clientIp(request)}`, 120, FIFTEEN_MIN);
  const username = (url.searchParams.get("u") ?? "").trim().slice(0, 64);
  const row = username
    ? await env.DB.prepare("SELECT kdf_salt, kdf_m, kdf_t, kdf_p FROM users WHERE username = ?1 AND kdf_salt != ''")
        .bind(username)
        .first<{ kdf_salt: string; kdf_m: number; kdf_t: number; kdf_p: number }>()
    : null;
  const body: SaltResponse = row
    ? { salt: row.kdf_salt, m: row.kdf_m, t: row.kdf_t, p: row.kdf_p }
    : { salt: await fakeSalt(env, username), m: KDF.memoryKiB, t: KDF.passes, p: KDF.parallelism };
  return json(body, 200, { "Cache-Control": "no-store" });
}

async function register(request: Request, env: Env): Promise<Response> {
  await rateLimit(env, `register:${clientIp(request)}`, 10, FIFTEEN_MIN);
  if (!(await readSiteSettings(env)).registrationOpen) {
    throw new HttpError(403, "Sign-ups are closed right now. Ask an admin to create an account for you.");
  }
  const body = onlyKeys(await readJson<unknown>(request, 8_000), [
    "username",
    "displayName",
    "authKey",
    "salt",
    "keys",
  ]);
  const username = validUsername(body.username);
  const displayName = validDisplayName(body.displayName, username);
  const creds = parseCredentials(body);

  const existing = await env.DB.prepare("SELECT 1 FROM users WHERE username = ?1").bind(username).first();
  if (existing) throw new HttpError(409, "That username is taken.");

  const id = crypto.randomUUID();
  const now = Date.now();
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (id, username, display_name, auth_hash, kdf_salt, kdf_m, kdf_t, kdf_p, created_at, last_login_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`,
      ).bind(
        id,
        username,
        displayName,
        await authHashFor(env, creds.authKey),
        creds.salt,
        KDF.memoryKiB,
        KDF.passes,
        KDF.parallelism,
        now,
      ),
      saveKeysStatement(env, id, creds.keys),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, "That username is taken.");
    throw err;
  }

  const { token, maxAge } = await createSession(env, id, {
    device: describeDevice(request),
    location: describeLocation(request),
  });
  return json({ user: await loadMe(env, id), keys: creds.keys }, 201, { "Set-Cookie": sessionCookie(token, maxAge) });
}

async function login(request: Request, env: Env): Promise<Response> {
  const body = onlyKeys(await readJson<unknown>(request, 2_000), ["username", "authKey", "totp", "recoveryCode"]);
  const username = typeof body.username === "string" ? body.username.trim().slice(0, 64) : "";
  const authKey = fromB64Url(body.authKey, KDF.authKeyBytes);
  const wellFormed = authKey?.byteLength === KDF.authKeyBytes;

  await rateLimit(env, `login-ip:${clientIp(request)}`, 20, FIFTEEN_MIN);
  await rateLimit(env, `login-user:${username.toLowerCase()}`, 10, FIFTEEN_MIN);

  const row = await env.DB.prepare("SELECT id, auth_hash, suspended_at FROM users WHERE username = ?1")
    .bind(username)
    .first<{ id: string; auth_hash: string; suspended_at: number | null }>();

  // Unknown users and malformed keys run the same single HMAC + constant-time compare as real ones.
  const probe = wellFormed ? authKey : new Uint8Array(KDF.authKeyBytes);
  const ok = (await checkAuthKey(env, probe, row?.auth_hash ?? null)) && wellFormed;
  if (!row || !ok) throw new HttpError(401, "Wrong username or password.");
  // Only revealed after a correct password, so it can't be used to probe accounts.
  if (row.suspended_at !== null) throw new HttpError(403, "This account has been suspended.");

  // Optional inline code (contract: totp / recoveryCode); otherwise a 2-step account gets a challenge to answer.
  const code =
    typeof body.totp === "string" ? body.totp : typeof body.recoveryCode === "string" ? body.recoveryCode : "";
  if (code) {
    const done = await finishSecondFactor(env, request, row.id, code);
    if (done) return done;
  }
  return startLogin(env, request, row.id);
}

async function publicKeys(request: Request, env: Env, username: string): Promise<Response> {
  await requireUser(request, env);
  const row = await env.DB.prepare(
    "SELECT k.x25519, k.ed25519 FROM user_keys k JOIN users u ON u.id = k.user_id WHERE u.username = ?1 AND u.suspended_at IS NULL",
  )
    .bind(username)
    .first<{ x25519: string; ed25519: string }>();
  if (!row) throw new HttpError(404, "Not found.");
  return json({ x25519: row.x25519, ed25519: row.ed25519 });
}

async function ownKeys(request: Request, env: Env): Promise<Response> {
  const me = await requireUser(request, env);
  const keys = await loadKeyBundle(env, me.id);
  if (!keys) throw new HttpError(404, "Not found.");
  return json({ keys });
}
