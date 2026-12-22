import { env, SELF } from "cloudflare:test";

const ORIGIN = "https://relay.test";
export const PASSWORD = "correct-horse-battery-9";

export const db = (env as unknown as { DB: D1Database }).DB;

let ipCounter = 0;
/** A fresh fake client IP, so per-IP rate limits of one test never leak into another. */
export const freshIp = () => `10.0.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;

export interface Client {
  cookie: string;
  ip: string;
  userId?: string;
  username?: string;
}

export function newClient(): Client {
  return { cookie: "", ip: freshIp() };
}

/** Same-origin request (as a browser would send it), carrying the client's session cookie. */
/**
 * Channel creation and rotation must carry a key check. Tests that do not care supply a deterministic one: the
 * server only compares it for equality, so `ck<epoch>-<channel>` for the epoch being created or sealed works everywhere
 * (explicit checks in a body are never touched).
 */
function withKeyCheck(method: string, path: string, body: unknown): unknown {
  if (method !== "POST" || typeof body !== "object" || body === null || "keyCheck" in body) return body;
  const b = body as Record<string, any>;
  if (path === "/api/guilds" && b.channel && !b.channel.keyCheck)
    return { ...b, channel: { ...b.channel, keyCheck: `ck1-${b.channel.id}` } };
  if (/^\/api\/guilds\/[0-9a-f-]{36}\/channels$/.test(path) && typeof b.id === "string")
    return { ...b, keyCheck: `ck1-${b.id}` };
  const m = path.match(/\/channels\/([0-9a-f-]{36})\/(rotate|keys)$/);
  if (m && m[2] === "rotate" && typeof b.expectedEpoch === "number")
    return { ...b, keyCheck: `ck${b.expectedEpoch + 1}-${m[1]}` };
  if (m && m[2] === "keys" && typeof b.epoch === "number") return { ...b, keyCheck: `ck${b.epoch}-${m[1]}` };
  return body;
}

export async function api(
  client: Client,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; body: any; headers: Headers }> {
  const headers: Record<string, string> = { Origin: ORIGIN, "CF-Connecting-IP": client.ip, ...extraHeaders };
  if (client.cookie) headers.Cookie = client.cookie;
  let payload: BodyInit | undefined;
  if (body instanceof Uint8Array) payload = body;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(withKeyCheck(method, path, body));
  }
  const res = await SELF.fetch(`${ORIGIN}${path}`, { method, headers, body: payload });
  const set = res.headers.get("set-cookie");
  if (set) {
    const pair = set.split(";")[0];
    client.cookie = pair.endsWith("=") ? "" : pair;
  }
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** Stand-in for the browser's Argon2id: deterministic, 32 bytes, different per password (the server cannot tell). */
export async function authKeyFor(password: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`authKey:${password}`))));
}

export const SALT = b64url(new Uint8Array(16).fill(7));

/** A well-formed (but meaningless) sealed key bundle. */
export function fakeKeys() {
  return {
    x25519: b64url(new Uint8Array(32).fill(1)),
    ed25519: b64url(new Uint8Array(32).fill(2)),
    wrapped: b64url(new Uint8Array(60).fill(3)),
    recoveryWrapped: b64url(new Uint8Array(60).fill(4)),
  };
}

export async function registerBody(username: string, password = PASSWORD) {
  return { username, displayName: username, authKey: await authKeyFor(password), salt: SALT, keys: fakeKeys() };
}

export const loginBody = async (username: string, password = PASSWORD) => ({
  username,
  authKey: await authKeyFor(password),
});

export async function register(username: string, password = PASSWORD): Promise<Client> {
  const client = newClient();
  const res = await api(client, "POST", "/api/auth/register", await registerBody(username, password));
  if (res.status !== 201) throw new Error(`register ${username} failed: ${res.status} ${JSON.stringify(res.body)}`);
  client.userId = res.body.user.id;
  client.username = username;
  return client;
}

/** Opens a DM request from `a` to `b` and returns the room id. */
export async function openDm(a: Client, b: Client): Promise<string> {
  const res = await api(a, "POST", "/api/rooms/dm", { username: b.username });
  if (res.status !== 200) throw new Error(`openDm failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.room.id;
}

export async function acceptedDm(a: Client, b: Client): Promise<string> {
  const roomId = await openDm(a, b);
  const res = await api(b, "POST", `/api/rooms/${roomId}/accept`);
  if (res.status !== 200) throw new Error(`accept failed: ${res.status}`);
  return roomId;
}

/** Opens a room WebSocket and collects every event the room sends. */
export async function connectRoom(client: Client, roomId: string, origin = ORIGIN) {
  const res = await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/ws`, {
    headers: { Upgrade: "websocket", Origin: origin, Cookie: client.cookie, "CF-Connecting-IP": client.ip },
  });
  const ws = res.webSocket;
  if (!ws) return { status: res.status, ws: null, events: [] as any[], waitFor: async () => null as any };
  ws.accept();
  const events: any[] = [];
  ws.addEventListener("message", (e) => events.push(JSON.parse(e.data as string)));
  const waitFor = async (pred: (e: any) => boolean, ms = 3000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const hit = events.find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 15));
    }
    return null;
  };
  return { status: res.status, ws, events, waitFor };
}

/** Opens the app-wide Lobby socket and collects its events. */
export async function connectLobby(client: Client) {
  const res = await SELF.fetch(`${ORIGIN}/api/lobby`, {
    headers: { Upgrade: "websocket", Origin: ORIGIN, Cookie: client.cookie, "CF-Connecting-IP": client.ip },
  });
  const ws = res.webSocket!;
  ws.accept();
  const events: any[] = [];
  ws.addEventListener("message", (e) => events.push(JSON.parse(e.data as string)));
  const count = () => events.filter((e) => e.type === "rooms-changed").length;
  /** Resolves true when a rooms-changed event arrived after `since` events had been counted. */
  const changedSince = async (since: number, ms = 2000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      if (count() > since) return true;
      await new Promise((r) => setTimeout(r, 15));
    }
    return false;
  };
  return { ws, events, count, changedSince };
}

// ---- TOTP helper (RFC 6238) so tests can complete a real 2FA flow ----
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32decode(s: string): Uint8Array {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const c of s) {
    value = (value << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export async function totp(secret: string, stepOffset = 0): Promise<string> {
  const counter = Math.floor(Date.now() / 30_000) + stepOffset;
  const key = await crypto.subtle.importKey("raw", b32decode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const msg = new DataView(new ArrayBuffer(8));
  msg.setUint32(4, counter);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg.buffer));
  const off = mac[19] & 0xf;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 1_000_000).padStart(6, "0");
}
