import { toB64url } from "../shared/crypto/bytes";
import { cleanName } from "../shared/bots";
import { foldName } from "../shared/profile";
import { BOT_LIMITS, BOT_SCOPES } from "../shared/bots";
import { HEX_COLOR_RE } from "../shared/types/colors";
import type { SessionUser } from "./auth";
import { rateLimit } from "./auth";
import type { Env } from "./env";
import { readSiteSettings } from "./features";
import { HttpError, json } from "./http";
import { call, guildStub, ID, requireMember } from "./guilds-core";
import { array, bool, object, oneOf, optional, readBody, string, uuid } from "./schema";

/**
 * Incoming webhooks (8h) and bot tokens (8i): token minting and checking, the unauthenticated routes
 * (`/api/hooks/...`, `/api/bots/...`) and the manager routes under `/api/guilds/:id/{webhooks,bots}`.
 *
 * Unauthenticated traffic must not cost Durable Object requests or D1 writes (plan R1): every token carries an HMAC
 * tag keyed by a per-deployment secret and bound to kind, guild, id and secret, checked here before any Guild is
 * called; the Guild then compares SHA-256(secret) with its stored hash. No `rateLimit()` (a D1 write per call) on these
 * routes: a per-isolate limiter and a 60 s negative cache stand in front of the one DO call. No outbound requests.
 */

const enc = new TextEncoder();
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const TOKEN_RE = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/;
const GUILD_RE = new RegExp(`^/api/guilds/${ID}(/.*)?$`);
const HOOK_RE = new RegExp(`^/api/hooks/${ID}/${ID}/([A-Za-z0-9_.-]{1,100})$`);
const RESPONSE_RE = new RegExp(`^/api/bots/interactions/${ID}/response$`);
const ITEM_RE = new RegExp(`^/(webhooks|bots)/${ID}(/rotate)?$`);

// ---------- tokens ----------

type Kind = "wh" | "bot";
let keyP: Promise<CryptoKey> | null = null;

async function loadKey(env: Env): Promise<CryptoKey> {
  let row = await env.DB.prepare("SELECT value FROM app_secrets WHERE name = 'bot_token_key'").first<{
    value: string;
  }>();
  if (!row) {
    // Two isolates racing on first use agree on the stored value (INSERT OR IGNORE, then read).
    await env.DB.prepare("INSERT OR IGNORE INTO app_secrets (name, value) VALUES ('bot_token_key', ?1)")
      .bind(toB64url(crypto.getRandomValues(new Uint8Array(32))))
      .run();
    row = await env.DB.prepare("SELECT value FROM app_secrets WHERE name = 'bot_token_key'").first<{ value: string }>();
  }
  return crypto.subtle.importKey(
    "raw",
    enc.encode(`relay-bot-v1|${row!.value}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
const key = (env: Env) =>
  (keyP ??= loadKey(env).catch((e: unknown) => {
    keyP = null;
    throw e;
  }));

const message = (kind: Kind, guildId: string, id: string, secret: string) =>
  enc.encode(`${kind}|${guildId}|${id}|${secret}`);

const decodeB64Url = (s: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

async function sha256B64(s: string): Promise<string> {
  return toB64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
}

/** A fresh token: the secret (32 random bytes), its HMAC tag, and the SHA-256 the Guild stores. */
/** A webhook or bot may not be named like "System" or like a member (username, display name or nickname). */
async function assertNameFree(
  env: Env,
  stub: ReturnType<typeof guildStub>,
  guildId: string,
  actor: string,
  raw: string,
): Promise<void> {
  let key: string;
  try {
    key = foldName(cleanName(raw));
  } catch {
    return; // the Guild reports the invalid name with its own message
  }
  const taken = new Set<string>(["system"]);
  const { results } = await env.DB.prepare(
    "SELECT u.username, u.display_name AS displayName FROM guild_members gm JOIN users u ON u.id = gm.user_id WHERE gm.guild_id = ?1 LIMIT 5000",
  )
    .bind(guildId)
    .all<{ username: string; displayName: string }>();
  for (const u of results) {
    taken.add(foldName(u.username));
    taken.add(foldName(u.displayName));
  }
  for (const m of await call(() => stub.members(actor))) if (m.nickname) taken.add(foldName(m.nickname));
  if (taken.has(key)) throw new HttpError(409, "Someone in this server already uses that name.", "name_taken");
}

export async function mintToken(env: Env, kind: Kind, guildId: string, id: string) {
  const secret = toB64url(crypto.getRandomValues(new Uint8Array(32)));
  const tag = toB64url(
    new Uint8Array(await crypto.subtle.sign("HMAC", await key(env), message(kind, guildId, id, secret))),
  );
  return { secret, tag, token: `${secret}.${tag}`, hash: await sha256B64(secret) };
}

/** True only for a secret this deployment minted for exactly this kind, guild and id. Constant time inside WebCrypto. */
async function tagOk(env: Env, kind: Kind, guildId: string, id: string, secret: string, tag: string): Promise<boolean> {
  if (!SECRET_RE.test(secret) || !SECRET_RE.test(tag)) return false;
  return crypto.subtle
    .verify("HMAC", await key(env), decodeB64Url(tag), message(kind, guildId, id, secret))
    .catch(() => false);
}

// ---------- per-isolate guards ----------

/**
 * Answers the Guild already gave that will not change soon, replayed here without a Durable Object request: a refused
 * token (401, rotated, deleted or wrong) for 60 s, a webhook whose channel is gone or encrypted-only (404, 409
 * plain_off) for 60 s, and a token over its daily cap (429 rate_day) until midnight UTC.
 */
interface Refusal {
  until: number;
  status: number;
  message: string;
  code?: string;
}
const refused = new Map<string, Refusal>();
const NEG_MS = 60_000;
/** For tests: the cache lives as long as the isolate. */
export const clearRefusals = (): void => refused.clear();
const hits = new Map<string, number[]>();

function guard(limitKey: string, max: number): void {
  const now = Date.now();
  if (hits.size > 5000) hits.clear();
  const list = (hits.get(limitKey) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= max) throw new HttpError(429, "Too many requests. Slow down.", "rate_minute");
  list.push(now);
  hits.set(limitKey, list);
}
/** The remembered refusal for this token, as the error to throw, or null. */
function remembered(k: string): HttpError | null {
  const r = refused.get(k);
  if (!r || r.until <= Date.now()) return null;
  return new HttpError(r.status, r.message, r.code);
}
function refuse(k: string, e?: HttpError): void {
  if (refused.size > 5000) refused.clear();
  const day = e?.code === "rate_day";
  refused.set(k, {
    until: Date.now() + (day ? secondsToMidnight() * 1000 : NEG_MS),
    status: e?.status ?? 401,
    message: e?.message ?? "Invalid token.",
    code: e?.code,
  });
}

const secondsToMidnight = () => {
  const d = new Date();
  return Math.max(
    60,
    Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - d.getTime()) / 1000),
  );
};

/** Turns a 429 from the Guild or the guards into a response with `Retry-After` (a plain HttpError cannot carry headers). */
function retryable(e: unknown): Response | null {
  if (!(e instanceof HttpError) || e.status !== 429) return null;
  const wait = e.code === "rate_day" ? secondsToMidnight() : 60;
  return json({ error: e.message, code: e.code }, 429, { "Retry-After": String(wait) });
}

async function enabled(env: Env): Promise<void> {
  if (!(await readSiteSettings(env)).bots)
    throw new HttpError(503, "Webhooks and bots are turned off for this app.", "bots_off");
}

const BAD_HOOK = () => new HttpError(401, "Invalid webhook token.");
const BAD_BOT = () => new HttpError(401, "Invalid bot token.");

// ---------- unauthenticated routes ----------

const hookBody = object({
  content: string(BOT_LIMITS.content, { raw: true, min: 1 }),
  username: optional(string(40, { raw: true })),
});
const commandsBody = object({ commands: { parse: (v: unknown) => v } });
const messageBody = object({ channelId: uuid, content: string(BOT_LIMITS.content, { raw: true, min: 1 }) });
const responseBody = object({
  content: string(BOT_LIMITS.content, { raw: true, min: 1 }),
  ephemeral: optional(bool()),
});

/** `Authorization: Bot <guild>.<bot>.<secret>.<tag>` -> ids and the hash to hand to the Guild. Throws 401 for anything off. */
async function botAuth(request: Request, env: Env) {
  const header = request.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bot ") || header.length > 200) throw BAD_BOT();
  const parts = header.slice(4).trim().split(".");
  if (parts.length !== 4) throw BAD_BOT();
  const [guildId, botId, secret, tag] = parts;
  if (!/^[0-9a-f-]{36}$/.test(guildId) || !/^[0-9a-f-]{36}$/.test(botId)) throw BAD_BOT();
  if (!(await tagOk(env, "bot", guildId, botId, secret, tag))) throw BAD_BOT();
  const hash = await sha256B64(secret);
  const nk = `b:${botId}:${hash}`;
  if (remembered(nk)?.status === 401) throw BAD_BOT();
  guard(`b:${botId}`, 120);
  return { guildId, botId, hash, nk };
}

/**
 * Runs one Guild call for a token; answers that will repeat are remembered so repeats cost nothing: 401 always;
 * `post` calls (they count toward the daily cap) also remember 429 rate_day; `hook` calls (one token, one channel)
 * also 404 and 409 plain_off. Calls that are not posts (commands, ephemeral replies) use `none`.
 */
type Mode = "none" | "post" | "hook";
async function viaGuild<T>(nk: string, fn: () => Promise<T>, mode: Mode = "none"): Promise<T> {
  const again = remembered(nk);
  if (again) throw again;
  try {
    return await call(fn);
  } catch (e) {
    if (e instanceof HttpError) {
      if (e.status === 401 || (mode !== "none" && e.code === "rate_day")) refuse(nk, e);
      else if (mode === "hook" && (e.status === 404 || e.code === "plain_off")) refuse(nk, e);
    }
    throw e;
  }
}

export async function routeBots(request: Request, env: Env, url: URL): Promise<Response | null> {
  const p = url.pathname;
  const m = request.method;
  const hook = p.match(HOOK_RE);
  const botsPath = p.startsWith("/api/bots/");
  if (!hook && !botsPath) return null;
  try {
    await enabled(env);

    if (hook) {
      if (m !== "POST") throw new HttpError(405, "Use POST.");
      const [, guildId, hookId, token] = hook;
      const t = token.match(TOKEN_RE);
      if (!t || !(await tagOk(env, "wh", guildId, hookId, t[1], t[2]))) throw BAD_HOOK();
      const hash = await sha256B64(t[1]);
      const nk = `h:${hookId}:${hash}`;
      const again = remembered(nk);
      if (again) throw again.status === 401 ? BAD_HOOK() : again;
      guard(`h:${hookId}`, 120);
      const body = await readBody(request, hookBody, BOT_LIMITS.bodyChars);
      try {
        return json(await viaGuild(nk, () => guildStub(env, guildId).hookPost(hookId, hash, body), "hook"), 201);
      } catch (e) {
        if (e instanceof HttpError && e.status === 401) throw BAD_HOOK();
        throw e;
      }
    }

    if (p === "/api/bots/gateway" && m === "GET") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
        throw new HttpError(426, "Expected a WebSocket upgrade.");
      // A browser must never hold a bot token: browsers send Origin, bots do not.
      if (request.headers.get("Origin")) throw new HttpError(403, "Bots connect from servers, not from browsers.");
      const a = await botAuth(request, env);
      const forwarded = new Request(request);
      forwarded.headers.delete("Authorization");
      forwarded.headers.set("X-Bot-Id", a.botId);
      forwarded.headers.set("X-Bot-Hash", a.hash);
      const res = await guildStub(env, a.guildId).fetch(forwarded);
      if (res.status === 401) {
        refuse(a.nk);
        throw BAD_BOT();
      }
      if (res.status === 403) throw new HttpError(403, 'This bot\'s token has no "commands" scope.', "scope");
      return res;
    }

    if (p === "/api/bots/commands" && m === "PUT") {
      const a = await botAuth(request, env);
      const b = await readBody(request, commandsBody, 40_000);
      return json(await viaGuild(a.nk, () => guildStub(env, a.guildId).botCommands(a.botId, a.hash, b.commands)));
    }
    if (p === "/api/bots/messages" && m === "POST") {
      const a = await botAuth(request, env);
      const b = await readBody(request, messageBody, BOT_LIMITS.bodyChars);
      return json(await viaGuild(a.nk, () => guildStub(env, a.guildId).botMessage(a.botId, a.hash, b), "post"), 201);
    }
    const resp = p.match(RESPONSE_RE);
    if (resp && m === "POST") {
      const a = await botAuth(request, env);
      const b = await readBody(request, responseBody, BOT_LIMITS.bodyChars);
      return json(await viaGuild(a.nk, () => guildStub(env, a.guildId).botRespond(a.botId, a.hash, resp[1], b)));
    }
    throw new HttpError(404, "Not found.");
  } catch (e) {
    const r = retryable(e);
    if (r) return r;
    throw e;
  }
}

// ---------- manager routes (signed-in members; the Guild checks manageWebhooks) ----------

const createHookBody = object({
  channelId: uuid,
  name: string(BOT_LIMITS.name, { min: 1 }),
  avatarColor: optional(string(7, { pattern: HEX_COLOR_RE })),
});
const createBotBody = object({
  name: string(BOT_LIMITS.name, { min: 1 }),
  avatarColor: optional(string(7, { pattern: HEX_COLOR_RE })),
  scopes: array(oneOf(BOT_SCOPES), BOT_SCOPES.length),
});

export async function routeIntegrations(
  request: Request,
  env: Env,
  url: URL,
  me: SessionUser,
): Promise<Response | null> {
  const match = url.pathname.match(GUILD_RE);
  if (!match) return null;
  const guildId = match[1];
  const rest = match[2] ?? "";
  const m = request.method;
  const item = rest.match(ITEM_RE);
  const isList = (rest === "/webhooks" || rest === "/bots") && (m === "GET" || m === "POST");
  if (!isList && !(item && ((item[3] && m === "POST") || (!item[3] && m === "DELETE")))) return null;

  await requireMember(env, guildId, me.id);
  const stub = guildStub(env, guildId);

  if (isList) {
    const hooks = rest === "/webhooks";
    if (m === "GET") {
      return hooks
        ? json({ webhooks: await call(() => stub.listWebhooks(me.id)) })
        : json({ bots: await call(() => stub.listBots(me.id)) });
    }
    await rateLimit(env, `integ-create:${me.id}`, 20, 60 * 60_000);
    const id = crypto.randomUUID();
    if (hooks) {
      const b = await readBody(request, createHookBody, 1_000);
      await assertNameFree(env, stub, guildId, me.id, b.name);
      const t = await mintToken(env, "wh", guildId, id);
      const webhook = await call(() =>
        stub.createWebhook(me.id, {
          id,
          channelId: b.channelId,
          name: b.name,
          avatarColor: b.avatarColor,
          tokenHash: t.hash,
        }),
      );
      return json({ webhook, token: t.token, path: `/api/hooks/${guildId}/${id}/${t.token}` }, 201);
    }
    const b = await readBody(request, createBotBody, 1_000);
    await assertNameFree(env, stub, guildId, me.id, b.name);
    const t = await mintToken(env, "bot", guildId, id);
    const bot = await call(() =>
      stub.createBot(me.id, { id, name: b.name, avatarColor: b.avatarColor, scopes: b.scopes, tokenHash: t.hash }),
    );
    return json({ bot, token: `Bot ${guildId}.${id}.${t.token}` }, 201);
  }

  const [, kind, id, rotate] = item!;
  if (rotate) {
    await rateLimit(env, `integ-rotate:${me.id}`, 30, 60 * 60_000);
    const hooks = kind === "webhooks";
    const t = await mintToken(env, hooks ? "wh" : "bot", guildId, id);
    await call(() => (hooks ? stub.rotateWebhook(me.id, id, t.hash) : stub.rotateBot(me.id, id, t.hash)));
    return json(
      hooks
        ? { token: t.token, path: `/api/hooks/${guildId}/${id}/${t.token}` }
        : { token: `Bot ${guildId}.${id}.${t.token}` },
    );
  }
  await call(() => (kind === "webhooks" ? stub.deleteWebhook(me.id, id) : stub.deleteBot(me.id, id)));
  return json({ ok: true });
}
