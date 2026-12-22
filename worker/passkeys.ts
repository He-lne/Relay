import { rateLimit, requireUser } from "./auth";
import { fromB64Url, onlyKeys, requireAuthKey, toB64Url } from "./authv2";
import type { Env } from "./env";
import { clientIp, HttpError, json, readJson } from "./http";
import { startLogin } from "./security";

/**
 * Passkeys (WebAuthn). Hand-written and minimal on purpose: `none` attestation, ES256 only, user verification
 * required, discoverable credentials (no username is sent at sign-in, so nothing reveals which accounts exist).
 * rpId is the request host and the origin must match exactly, so a passkey only works on the hostname it was made on.
 */

const FIFTEEN_MIN = 15 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_PASSKEYS = 10;
const NAME_MAX = 40;
const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------- minimal CBOR (definite lengths, ints/bytes/text/arrays/maps/simple) ----------

type Cbor = number | Uint8Array | string | boolean | null | Cbor[] | Map<Cbor, Cbor>;

function cborDecode(buf: Uint8Array, start = 0): { value: Cbor; end: number } {
  let pos = start;
  const read = (depth: number): Cbor => {
    if (depth > 8 || pos >= buf.length) throw new HttpError(400, "Invalid passkey data.");
    const head = buf[pos++];
    const major = head >> 5;
    const info = head & 31;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      throw new HttpError(400, "Invalid passkey data.");
    }
    let arg: number;
    if (info < 24) arg = info;
    else if (info === 24) arg = buf[pos++];
    else if (info === 25) {
      arg = (buf[pos] << 8) | buf[pos + 1];
      pos += 2;
    } else if (info === 26) {
      arg = new DataView(buf.buffer, buf.byteOffset + pos, 4).getUint32(0);
      pos += 4;
    } else throw new HttpError(400, "Invalid passkey data.");
    if (arg === undefined || Number.isNaN(arg)) throw new HttpError(400, "Invalid passkey data.");
    switch (major) {
      case 0:
        return arg;
      case 1:
        return -1 - arg;
      case 2:
      case 3: {
        if (arg > buf.length - pos) throw new HttpError(400, "Invalid passkey data.");
        const bytes = buf.slice(pos, pos + arg);
        pos += arg;
        return major === 2 ? bytes : dec.decode(bytes);
      }
      case 4: {
        if (arg > 64) throw new HttpError(400, "Invalid passkey data.");
        return Array.from({ length: arg }, () => read(depth + 1));
      }
      case 5: {
        if (arg > 64) throw new HttpError(400, "Invalid passkey data.");
        const map = new Map<Cbor, Cbor>();
        for (let i = 0; i < arg; i++) {
          const k = read(depth + 1);
          map.set(k, read(depth + 1));
        }
        return map;
      }
      default:
        throw new HttpError(400, "Invalid passkey data.");
    }
  };
  const value = read(0);
  return { value, end: pos };
}

// ---------- helpers ----------

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

const equal = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

function bad(): never {
  throw new HttpError(400, "That passkey couldn't be verified.");
}

function bytesField(v: unknown, max: number): Uint8Array {
  const b = fromB64Url(v, max);
  if (!b) bad();
  return b;
}

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
}

function parseClientData(raw: Uint8Array, type: string, url: URL): ClientData {
  let data: ClientData;
  try {
    data = JSON.parse(dec.decode(raw)) as ClientData;
  } catch {
    bad();
  }
  if (data.type !== type || data.origin !== url.origin || data.crossOrigin === true) bad();
  if (typeof data.challenge !== "string") bad();
  return data;
}

/** Atomically spends a challenge: single use, 5 minute expiry, bound to the purpose (and to the user when set). */
async function consumeChallenge(env: Env, challenge: string, purpose: string, userId: string | null): Promise<void> {
  const row = await env.DB.prepare(
    `DELETE FROM webauthn_challenges
      WHERE challenge = ?1 AND purpose = ?2 AND expires_at > ?3 AND (user_id IS ?4)
      RETURNING id`,
  )
    .bind(challenge, purpose, Date.now(), userId)
    .first();
  if (!row) bad();
}

async function newChallenge(env: Env, purpose: string, userId: string | null): Promise<string> {
  const challenge = toB64Url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    // Expired challenges are swept here instead of by a cron job.
    env.DB.prepare("DELETE FROM webauthn_challenges WHERE expires_at < ?1").bind(Date.now()),
    env.DB.prepare(
      "INSERT INTO webauthn_challenges (id, user_id, challenge, purpose, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)",
    ).bind(crypto.randomUUID(), userId, challenge, purpose, Date.now() + CHALLENGE_TTL_MS),
  ]);
  return challenge;
}

/** WebAuthn gives ES256 signatures as ASN.1 DER; WebCrypto wants raw r||s. */
function derToRaw(der: Uint8Array): Uint8Array {
  let p = 0;
  const len = () => {
    let l = der[p++];
    if (l & 0x80) {
      const n = l & 0x7f;
      if (n < 1 || n > 2) bad();
      l = 0;
      for (let i = 0; i < n; i++) l = (l << 8) | der[p++];
    }
    return l;
  };
  if (der[p++] !== 0x30) bad();
  if (len() !== der.length - p) bad();
  const out = new Uint8Array(64);
  for (let half = 0; half < 2; half++) {
    if (der[p++] !== 0x02) bad();
    const total = len();
    if (total < 1 || p + total > der.length) bad();
    let start = p;
    let l = total;
    while (l > 32 && der[start] === 0) {
      start++;
      l--;
    }
    if (l > 32) bad();
    out.set(der.subarray(start, start + l), half * 32 + (32 - l));
    p += total;
  }
  return out;
}

interface AuthData {
  rpIdHash: Uint8Array;
  flags: number;
  counter: number;
  rest: Uint8Array;
}

async function parseAuthData(authData: Uint8Array, url: URL): Promise<AuthData> {
  if (authData.length < 37) bad();
  const view = new DataView(authData.buffer, authData.byteOffset, authData.byteLength);
  const out = {
    rpIdHash: authData.subarray(0, 32),
    flags: authData[32],
    counter: view.getUint32(33),
    rest: authData.subarray(37),
  };
  if (!equal(out.rpIdHash, await sha256(enc.encode(url.hostname)))) bad();
  // User presence and user verification (PIN / biometrics) are both mandatory.
  if ((out.flags & FLAG_UP) === 0 || (out.flags & FLAG_UV) === 0) bad();
  return out;
}

const rateKey = (request: Request, what: string) => `passkey-${what}:${clientIp(request)}`;

// ---------- routes ----------

export async function routePasskeys(request: Request, env: Env, url: URL): Promise<Response | null> {
  const p = url.pathname;
  const m = request.method;
  if (!p.startsWith("/api/passkeys")) return null;
  // ORIGIN (a wrangler var, e.g. "https://chat.example.com") pins the relying party; without it the request host is used.
  const rp = env.ORIGIN ? new URL(env.ORIGIN) : url;
  if (p === "/api/passkeys/register/options" && m === "POST") return registerOptions(request, env, rp);
  if (p === "/api/passkeys/register/verify" && m === "POST") return registerVerify(request, env, rp);
  if (p === "/api/passkeys/login/options" && m === "POST") return loginOptions(request, env, rp);
  if (p === "/api/passkeys/login/verify" && m === "POST") return loginVerify(request, env, rp);
  if (p === "/api/passkeys" && m === "GET") return list(request, env);
  const match = p.match(/^\/api\/passkeys\/([0-9a-f-]{36})$/);
  if (match && m === "DELETE") return remove(request, env, match[1]);
  if (match && m === "PATCH") return rename(request, env, match[1]);
  throw new HttpError(404, "Not found.");
}

async function registerOptions(request: Request, env: Env, url: URL): Promise<Response> {
  const me = await requireUser(request, env);
  await rateLimit(env, rateKey(request, "reg"), 30, FIFTEEN_MIN);
  // Adding a passkey is persistent access, so it needs the password again (a stolen session is not enough).
  await rateLimit(env, `passkey-reauth:${me.id}`, 8, FIFTEEN_MIN);
  const body = onlyKeys(await readJson<unknown>(request, 1_000), ["authKey"]);
  await requireAuthKey(env, me.id, body.authKey);
  const { results } = await env.DB.prepare("SELECT cred_id FROM passkey_credentials WHERE user_id = ?1")
    .bind(me.id)
    .all<{ cred_id: string }>();
  if (results.length >= MAX_PASSKEYS) throw new HttpError(400, "You've reached the passkey limit. Remove one first.");
  return json({
    challenge: await newChallenge(env, "register", me.id),
    rp: { id: url.hostname, name: "Relay" },
    user: { id: toB64Url(enc.encode(me.id)), name: me.username, displayName: me.displayName },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    timeout: CHALLENGE_TTL_MS,
    attestation: "none",
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
    excludeCredentials: results.map((r) => ({ type: "public-key", id: r.cred_id })),
  });
}

async function registerVerify(request: Request, env: Env, url: URL): Promise<Response> {
  const me = await requireUser(request, env);
  await rateLimit(env, rateKey(request, "reg"), 30, FIFTEEN_MIN);
  const body = onlyKeys(await readJson<unknown>(request, 12_000), [
    "credentialId",
    "clientDataJSON",
    "attestationObject",
    "name",
  ]);
  const clientDataRaw = bytesField(body.clientDataJSON, 2048);
  const clientData = parseClientData(clientDataRaw, "webauthn.create", url);
  await consumeChallenge(env, clientData.challenge, "register", me.id);

  const credId = bytesField(body.credentialId, 1023);
  const att = cborDecode(bytesField(body.attestationObject, 8192)).value;
  if (!(att instanceof Map) || att.get("fmt") !== "none") bad();
  const authDataRaw = att.get("authData");
  if (!(authDataRaw instanceof Uint8Array)) bad();
  const auth = await parseAuthData(authDataRaw, url);
  if ((auth.flags & FLAG_AT) === 0 || auth.rest.length < 18) bad();
  const idLen = (auth.rest[16] << 8) | auth.rest[17];
  const attestedId = auth.rest.subarray(18, 18 + idLen);
  if (idLen === 0 || idLen > 1023 || !equal(attestedId, credId)) bad();
  const cose = cborDecode(auth.rest, 18 + idLen).value;
  if (!(cose instanceof Map)) bad();
  const x = cose.get(-2);
  const y = cose.get(-3);
  // EC2 (kty 2), ES256 (alg -7), P-256 (crv 1).
  if (cose.get(1) !== 2 || cose.get(3) !== -7 || cose.get(-1) !== 1) bad();
  if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) bad();
  const point = new Uint8Array(65);
  point[0] = 4;
  point.set(x, 1);
  point.set(y, 33);
  try {
    await crypto.subtle.importKey("raw", point, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  } catch {
    bad();
  }

  const name = typeof body.name === "string" ? body.name.trim().slice(0, NAME_MAX) : "";
  const id = crypto.randomUUID();
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM passkey_credentials WHERE user_id = ?1")
    .bind(me.id)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_PASSKEYS) throw new HttpError(400, "You've reached the passkey limit. Remove one first.");
  try {
    await env.DB.prepare(
      `INSERT INTO passkey_credentials (id, user_id, cred_id, public_key, counter, name, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
    )
      .bind(id, me.id, toB64Url(credId), toB64Url(point), auth.counter, name || "Passkey", Date.now())
      .run();
  } catch (err) {
    if (String(err).includes("UNIQUE")) throw new HttpError(409, "That passkey is already registered.");
    throw err;
  }
  return json({ passkey: { id, name: name || "Passkey", createdAt: Date.now(), lastUsedAt: null } }, 201);
}

async function loginOptions(request: Request, env: Env, url: URL): Promise<Response> {
  await rateLimit(env, rateKey(request, "login"), 30, FIFTEEN_MIN);
  return json({
    challenge: await newChallenge(env, "login", null),
    rpId: url.hostname,
    timeout: CHALLENGE_TTL_MS,
    userVerification: "required",
  });
}

async function loginVerify(request: Request, env: Env, url: URL): Promise<Response> {
  await rateLimit(env, rateKey(request, "login"), 30, FIFTEEN_MIN);
  const body = onlyKeys(await readJson<unknown>(request, 12_000), [
    "credentialId",
    "clientDataJSON",
    "authenticatorData",
    "signature",
    "userHandle",
  ]);
  const clientDataRaw = bytesField(body.clientDataJSON, 2048);
  const clientData = parseClientData(clientDataRaw, "webauthn.get", url);
  // Spent first: a failed attempt burns the challenge, so signatures cannot be tried repeatedly against it.
  await consumeChallenge(env, clientData.challenge, "login", null);

  const credId = toB64Url(bytesField(body.credentialId, 1023));
  const authDataRaw = bytesField(body.authenticatorData, 1024);
  const signature = bytesField(body.signature, 256);
  const row = await env.DB.prepare(
    `SELECT c.id, c.user_id, c.public_key, c.counter, u.suspended_at FROM passkey_credentials c
       JOIN users u ON u.id = c.user_id WHERE c.cred_id = ?1`,
  )
    .bind(credId)
    .first<{ id: string; user_id: string; public_key: string; counter: number; suspended_at: number | null }>();
  if (!row) throw new HttpError(401, "That passkey isn't recognised.");
  if (body.userHandle !== undefined && body.userHandle !== null && body.userHandle !== "") {
    if (!equal(bytesField(body.userHandle, 128), enc.encode(row.user_id))) bad();
  }

  const auth = await parseAuthData(authDataRaw, url);
  const signed = new Uint8Array(authDataRaw.length + 32);
  signed.set(authDataRaw);
  signed.set(await sha256(clientDataRaw), authDataRaw.length);
  const key = await crypto.subtle.importKey(
    "raw",
    bytesField(row.public_key, 65),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(signature), signed);
  if (!ok) throw new HttpError(401, "That passkey isn't recognised.");

  // A counter that does not rise means a cloned authenticator. Synced passkeys always report 0, which is fine.
  if ((auth.counter !== 0 || row.counter !== 0) && auth.counter <= row.counter) {
    throw new HttpError(401, "That passkey isn't recognised.");
  }
  const res = await env.DB.prepare(
    "UPDATE passkey_credentials SET counter = ?1, last_used_at = ?2 WHERE id = ?3 AND counter = ?4",
  )
    .bind(auth.counter, Date.now(), row.id, row.counter)
    .run();
  if (res.meta.changes !== 1) throw new HttpError(401, "That passkey isn't recognised.");
  if (row.suspended_at !== null) throw new HttpError(403, "This account has been suspended.");

  // A passkey replaces the password only as the sign-in factor. Accounts with two-step verification still
  // answer it. Either way the sealed keys need the password to open, so the client is told to ask for it.
  return startLogin(env, request, row.user_id, { passwordNeeded: true });
}

async function list(request: Request, env: Env): Promise<Response> {
  const me = await requireUser(request, env);
  const { results } = await env.DB.prepare(
    "SELECT id, name, created_at, last_used_at FROM passkey_credentials WHERE user_id = ?1 ORDER BY created_at",
  )
    .bind(me.id)
    .all<{ id: string; name: string; created_at: number; last_used_at: number | null }>();
  return json({
    passkeys: results.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at })),
  });
}

async function remove(request: Request, env: Env, id: string): Promise<Response> {
  const me = await requireUser(request, env);
  // Removing a passkey needs the password again, like adding one (a stolen session must not strip your sign-ins).
  await rateLimit(env, `passkey-reauth:${me.id}`, 8, FIFTEEN_MIN);
  const body = onlyKeys(await readJson<unknown>(request, 1_000), ["authKey"]);
  await requireAuthKey(env, me.id, body.authKey);
  const res = await env.DB.prepare("DELETE FROM passkey_credentials WHERE id = ?1 AND user_id = ?2")
    .bind(id, me.id)
    .run();
  if (res.meta.changes !== 1) throw new HttpError(404, "Not found.");
  return json({ ok: true });
}

async function rename(request: Request, env: Env, id: string): Promise<Response> {
  const me = await requireUser(request, env);
  const body = onlyKeys(await readJson<unknown>(request, 500), ["name"]);
  const name = typeof body.name === "string" ? body.name.trim().slice(0, NAME_MAX) : "";
  if (!name) throw new HttpError(400, "Give the passkey a name.");
  const res = await env.DB.prepare("UPDATE passkey_credentials SET name = ?1 WHERE id = ?2 AND user_id = ?3")
    .bind(name, id, me.id)
    .run();
  if (res.meta.changes !== 1) throw new HttpError(404, "Not found.");
  return json({ ok: true });
}
