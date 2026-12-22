import {
  BOT_LIMITS,
  BOT_SCOPES,
  BotError,
  cleanContent,
  cleanName,
  defangMentions,
  parseCommands,
  parseInteractFrame,
  parseOptionValues,
  type BotCommand,
  type BotScope,
  type BotSummary,
  type OptionValue,
} from "../shared/bots";
import { dayKey } from "../shared/day";
import { HEX_COLOR_RE } from "../shared/types/colors";
import { can, P, type PermissionName } from "../shared/permissions";
import type { GuildMessage } from "../shared/types/guilds";
import type { AuditLog } from "./guild-audit";
import { channelPerms, fail, isTimedOut, metaGet, timeoutOf } from "./guild-structure";

/**
 * Incoming webhooks (8h) and per-server bots with slash commands (8i), as plain functions over the Guild's sql handle.
 * The Worker has already verified the token's HMAC tag (so garbage never reaches this object) and hands over
 * SHA-256(secret); this module compares it in constant time. Nothing here makes an outbound request.
 *
 * Cost rules: counters live in memory and are written to `meta` on the first hit after the object wakes and then every
 * 10th hit (so a day of posting is a handful of row writes, never one per post, yet a daily cap still holds when the
 * object is evicted between posts); the bot gateway is a hibernating socket (the Guild answers "ping" through
 * setWebSocketAutoResponse, bots send no other frame); there is no timer and no alarm.
 */

export interface BotsHost {
  sql: SqlStorage;
  audit: AuditLog;
  authorize(actor: string, need: PermissionName): void;
  broadcastAll(event: object): void;
  sendTo(userId: string, event: object): void;
  /** The bot's open gateway sockets (at most one). */
  botSockets(botId: string): WebSocket[];
  closeBotSockets(botId: string, reason: string): void;
  /** False while the app owner's kill switch is on (cached for a minute). */
  botsOn(): Promise<boolean>;
  /** Throws 503 while the kill switch is on and 429 once the app-wide daily cap for plaintext posts is reached. */
  assertPlainAllowed(): Promise<void>;
  /** Writes one plaintext-marked message (epoch 0) and broadcasts it. */
  postPlain(author: string, channelId: string, name: string, content: string): Promise<GuildMessage>;
}

interface Interaction {
  botId: string;
  userId: string;
  channelId: string;
  command: string;
  exp: number;
}

/** In-memory counters. Lost when the object hibernates, which only loosens a rate limit and never writes. */
export class BotState {
  counters = new Map<string, { day: string; n: number; saved: number; wrote: boolean }>();
  minute = new Map<string, number[]>();
  users = new Map<string, number[]>();
  interactions = new Map<string, Interaction>();
}

export interface WebhookInfo {
  id: string;
  channelId: string;
  name: string;
  avatarColor: string | null;
  createdBy: string;
  createdAt: number;
}
export interface BotInfo {
  id: string;
  name: string;
  avatarColor: string | null;
  createdBy: string;
  createdAt: number;
  scopes: BotScope[];
  commandCount: number;
  online: boolean;
}

const FLUSH_EVERY = 10;

export function ensureBotSchema(sql: SqlStorage): void {
  sql.exec(`
  CREATE TABLE IF NOT EXISTS webhooks (
    id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, name TEXT NOT NULL, avatar_color TEXT, token_hash TEXT NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS bots (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, avatar_color TEXT, token_hash TEXT NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, scopes TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS commands (
    bot_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, options TEXT NOT NULL,
    PRIMARY KEY (bot_id, name)
  ) WITHOUT ROWID;
  `);
  // Channels created before Phase 8h have no flag: off (encrypted only) is the default.
  const has = sql.exec("SELECT 1 FROM pragma_table_info('channels') WHERE name = 'allow_plain'").toArray().length > 0;
  if (!has) sql.exec("ALTER TABLE channels ADD COLUMN allow_plain INTEGER NOT NULL DEFAULT 0");
}

/**
 * A webhook or bot works only while the person who made it is still a member and not timed out (a timeout strips
 * every power, and a webhook or bot is one of them). Revoking on kick/ban/leave deletes them; this covers the timeout.
 */
function creatorActive(sql: SqlStorage, createdBy: string): void {
  const until = timeoutOf(sql, createdBy);
  if (until === undefined || isTimedOut(until))
    fail(403, "This webhook or bot is paused while its creator is timed out.", "creator_inactive");
}

/** Compares two strings without stopping at the first difference (and without leaking their length). */
export function sameSecret(a: string, b: string): boolean {
  let d = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

const run = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    if (e instanceof BotError) fail(400, e.message);
    throw e;
  }
};

const channelRow = (sql: SqlStorage, id: string) =>
  sql.exec("SELECT id, allow_plain FROM channels WHERE id = ?1", id).toArray()[0];

function cleanColor(v: string | null | undefined): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (!HEX_COLOR_RE.test(v)) fail(400, "Invalid colour.");
  return v;
}

// ---------- counters ----------

function counter(h: BotsHost, st: BotState, key: string) {
  const day = dayKey();
  let c = st.counters.get(key);
  if (!c) {
    const [d, n] = (metaGet(h.sql, "cnt:" + key) ?? "").split(":");
    const saved = d === day ? Number(n) || 0 : 0;
    c = { day, n: saved, saved, wrote: false };
    st.counters.set(key, c);
  } else if (c.day !== day) {
    c.day = day;
    c.n = 0;
    c.saved = 0;
    c.wrote = false;
  }
  return c;
}

function bump(h: BotsHost, st: BotState, key: string): void {
  const c = counter(h, st, key);
  c.n++;
  // The first hit after a wake is written at once: an object evicted between posts must not forget them, or pacing
  // posts (fewer than ten per wake) would never reach a daily cap.
  if (!c.wrote || c.n - c.saved >= FLUSH_EVERY) {
    h.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES (?1, ?2)", "cnt:" + key, `${c.day}:${c.n}`);
    c.saved = c.n;
    c.wrote = true;
  }
}

const dropCounters = (h: BotsHost, st: BotState, key: string) => {
  st.counters.delete(key);
  st.minute.delete(key);
  h.sql.exec("DELETE FROM meta WHERE k = ?1", "cnt:" + key);
};

function minuteFull(st: BotState, key: string): boolean {
  const now = Date.now();
  const list = (st.minute.get(key) ?? []).filter((t) => now - t < 60_000);
  st.minute.set(key, list);
  return list.length >= BOT_LIMITS.perMinute;
}

/** Layered caps for one post by `who` ("wh:id" or "bot:id"): per minute, per day, per guild per day. Counts on success. */
function checkPostCaps(h: BotsHost, st: BotState, who: string): void {
  if (minuteFull(st, who)) fail(429, "Posting too fast. Slow down.", "rate_minute");
  if (counter(h, st, who).n >= BOT_LIMITS.perDay) fail(429, "This webhook or bot reached its daily limit.", "rate_day");
  if (counter(h, st, "guild-plain").n >= BOT_LIMITS.perDayGuild)
    fail(429, "This server reached its daily limit for webhook and bot posts.", "rate_day");
}
function countPost(h: BotsHost, st: BotState, who: string): void {
  st.minute.get(who)?.push(Date.now());
  bump(h, st, who);
  bump(h, st, "guild-plain");
}

// ---------- webhooks ----------

const webhookInfo = (r: Record<string, SqlStorageValue>): WebhookInfo => ({
  id: r.id as string,
  channelId: r.channel_id as string,
  name: r.name as string,
  avatarColor: (r.avatar_color as string | null) ?? null,
  createdBy: r.created_by as string,
  createdAt: r.created_at as number,
});

/** A manager reaches only webhooks in channels they can see and post in themselves (no private-channel leak or pivot). */
const reaches = (h: BotsHost, actor: string, channelId: string): boolean => {
  const perms = channelPerms(h.sql, actor, channelId);
  return can(perms, P.view) && can(perms, P.send);
};

export function listWebhooks(h: BotsHost, actor: string): WebhookInfo[] {
  h.authorize(actor, "manageWebhooks");
  return h.sql
    .exec("SELECT id, channel_id, name, avatar_color, created_by, created_at FROM webhooks ORDER BY created_at")
    .toArray()
    .map(webhookInfo)
    .filter((w) => reaches(h, actor, w.channelId));
}

export function createWebhook(
  h: BotsHost,
  actor: string,
  p: { id: string; channelId: string; name: string; avatarColor?: string | null; tokenHash: string },
): WebhookInfo {
  h.authorize(actor, "manageWebhooks");
  const name = run(() => cleanName(p.name));
  const color = cleanColor(p.avatarColor);
  if (!channelRow(h.sql, p.channelId) || !reaches(h, actor, p.channelId)) fail(404, "Not found.");
  const type = h.sql.exec("SELECT type FROM channels WHERE id = ?1", p.channelId).one().type;
  if (type === "voice") fail(400, "Webhooks post to text channels.");
  const n = h.sql.exec("SELECT COUNT(*) AS n FROM webhooks").one().n as number;
  if (n >= BOT_LIMITS.webhooksPerGuild) fail(400, "This server has the maximum number of webhooks.");
  const now = Date.now();
  h.sql.exec(
    "INSERT INTO webhooks (id, channel_id, name, avatar_color, token_hash, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    p.id,
    p.channelId,
    name,
    color,
    p.tokenHash,
    actor,
    now,
  );
  h.audit.record(actor, "webhook.create", p.id, { ch: p.channelId });
  return { id: p.id, channelId: p.channelId, name, avatarColor: color, createdBy: actor, createdAt: now };
}

export function rotateWebhook(h: BotsHost, actor: string, id: string, tokenHash: string): { id: string } {
  h.authorize(actor, "manageWebhooks");
  const w = h.sql.exec("SELECT channel_id FROM webhooks WHERE id = ?1", id).toArray()[0];
  if (!w || !reaches(h, actor, w.channel_id as string)) fail(404, "Not found.");
  h.sql.exec("UPDATE webhooks SET token_hash = ?2 WHERE id = ?1", id, tokenHash);
  h.audit.record(actor, "webhook.rotate", id);
  return { id };
}

export function deleteWebhook(h: BotsHost, st: BotState, actor: string, id: string): void {
  h.authorize(actor, "manageWebhooks");
  const w = h.sql.exec("SELECT channel_id FROM webhooks WHERE id = ?1", id).toArray()[0];
  if (!w || !reaches(h, actor, w.channel_id as string)) fail(404, "Not found.");
  h.sql.exec("DELETE FROM webhooks WHERE id = ?1", id);
  dropCounters(h, st, "wh:" + id);
  h.audit.record(actor, "webhook.delete", id);
}

/** A POST to a webhook URL. The Worker checked the token's tag; here the stored hash decides. */
export async function hookPost(
  h: BotsHost,
  st: BotState,
  id: string,
  hash: string,
  body: { content: string; username?: string },
): Promise<{ id: number }> {
  const r = h.sql.exec("SELECT channel_id, name, token_hash, created_by FROM webhooks WHERE id = ?1", id).toArray()[0];
  // Same work for a missing hook and a wrong token: no oracle for which hooks exist.
  const ok = sameSecret((r?.token_hash as string | undefined) ?? "-".repeat(43), hash);
  if (!r || !ok) fail(401, "Invalid webhook token.");
  creatorActive(h.sql, r!.created_by as string);
  const channelId = r!.channel_id as string;
  const ch = channelRow(h.sql, channelId);
  if (!ch) fail(404, "Not found.");
  if (!ch!.allow_plain) fail(409, "This channel only accepts encrypted messages.", "plain_off");
  await h.assertPlainAllowed();
  const who = "wh:" + id;
  checkPostCaps(h, st, who);
  const name = body.username === undefined ? (r!.name as string) : run(() => cleanName(body.username!));
  const content = run(() => defangMentions(cleanContent(body.content)));
  const msg = await h.postPlain(who, channelId, name, content);
  countPost(h, st, who);
  return { id: msg.id };
}

// ---------- bots ----------

function botRow(sql: SqlStorage, id: string, hash: string, scope?: BotScope) {
  const r = sql.exec("SELECT id, name, token_hash, scopes, created_by FROM bots WHERE id = ?1", id).toArray()[0];
  const ok = sameSecret((r?.token_hash as string | undefined) ?? "-".repeat(43), hash);
  if (!r || !ok) fail(401, "Invalid bot token.");
  const scopes = (r!.scopes as string).split(",");
  if (scope && !scopes.includes(scope)) fail(403, `This bot's token has no "${scope}" scope.`, "scope");
  return {
    id: r!.id as string,
    name: r!.name as string,
    scopes: scopes as BotScope[],
    createdBy: r!.created_by as string,
  };
}

/** Used by the gateway upgrade: token and scope, nothing else. */
export const authBot = (sql: SqlStorage, id: string, hash: string, scope?: BotScope) => botRow(sql, id, hash, scope);

const readCommands = (sql: SqlStorage, botId: string): BotCommand[] =>
  sql
    .exec("SELECT name, description, options FROM commands WHERE bot_id = ?1 ORDER BY name", botId)
    .toArray()
    .map((c) => ({
      name: c.name as string,
      description: c.description as string,
      options: JSON.parse(c.options as string) as BotCommand["options"],
    }));

/** For the structure payload: every bot's public face (name, colour, commands). No token, no hash. One query. */
export function botsForStructure(sql: SqlStorage): BotSummary[] {
  const out = new Map<string, BotSummary>();
  const rows = sql
    .exec(
      `SELECT b.id, b.name, b.avatar_color, c.name AS cmd, c.description, c.options
         FROM bots b LEFT JOIN commands c ON c.bot_id = b.id ORDER BY b.created_at, b.id, c.name`,
    )
    .toArray();
  for (const r of rows) {
    let bot = out.get(r.id as string);
    if (!bot) {
      bot = {
        id: r.id as string,
        name: r.name as string,
        avatarColor: (r.avatar_color as string | null) ?? null,
        commands: [],
      };
      out.set(bot.id, bot);
    }
    if (r.cmd !== null)
      bot.commands.push({
        name: r.cmd as string,
        description: r.description as string,
        options: JSON.parse(r.options as string) as BotCommand["options"],
      });
  }
  return [...out.values()];
}

export function listBots(h: BotsHost, actor: string): BotInfo[] {
  h.authorize(actor, "manageWebhooks");
  return h.sql
    .exec(
      `SELECT b.id, b.name, b.avatar_color, b.created_by, b.created_at, b.scopes,
              (SELECT COUNT(*) FROM commands c WHERE c.bot_id = b.id) AS n
         FROM bots b ORDER BY b.created_at`,
    )
    .toArray()
    .map((r) => ({
      id: r.id as string,
      name: r.name as string,
      avatarColor: (r.avatar_color as string | null) ?? null,
      createdBy: r.created_by as string,
      createdAt: r.created_at as number,
      scopes: (r.scopes as string).split(",") as BotScope[],
      commandCount: r.n as number,
      online: h.botSockets(r.id as string).length > 0,
    }));
}

export function createBot(
  h: BotsHost,
  actor: string,
  p: { id: string; name: string; avatarColor?: string | null; scopes: readonly string[]; tokenHash: string },
): BotInfo {
  h.authorize(actor, "manageWebhooks");
  const name = run(() => cleanName(p.name));
  const color = cleanColor(p.avatarColor);
  const scopes = BOT_SCOPES.filter((s) => p.scopes.includes(s));
  if (!scopes.length || scopes.length !== p.scopes.length || new Set(p.scopes).size !== p.scopes.length)
    fail(400, "Choose at least one known scope, each once.");
  const n = h.sql.exec("SELECT COUNT(*) AS n FROM bots").one().n as number;
  if (n >= BOT_LIMITS.botsPerGuild) fail(400, "This server has the maximum number of bots.");
  const now = Date.now();
  h.sql.exec(
    "INSERT INTO bots (id, name, avatar_color, token_hash, created_by, created_at, scopes) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    p.id,
    name,
    color,
    p.tokenHash,
    actor,
    now,
    scopes.join(","),
  );
  h.audit.record(actor, "bot.create", p.id);
  h.broadcastAll({ type: "structure" });
  return {
    id: p.id,
    name,
    avatarColor: color,
    createdBy: actor,
    createdAt: now,
    scopes,
    commandCount: 0,
    online: false,
  };
}

export function rotateBot(h: BotsHost, actor: string, id: string, tokenHash: string): { id: string } {
  h.authorize(actor, "manageWebhooks");
  if (h.sql.exec("UPDATE bots SET token_hash = ?2 WHERE id = ?1", id, tokenHash).rowsWritten === 0)
    fail(404, "Not found.");
  h.closeBotSockets(id, "Token rotated");
  h.audit.record(actor, "bot.rotate", id);
  return { id };
}

export function deleteBot(h: BotsHost, st: BotState, actor: string, id: string): void {
  h.authorize(actor, "manageWebhooks");
  if (h.sql.exec("DELETE FROM bots WHERE id = ?1", id).rowsWritten === 0) fail(404, "Not found.");
  h.sql.exec("DELETE FROM commands WHERE bot_id = ?1", id);
  h.sql.exec("DELETE FROM meta WHERE k = ?1", "cmdput:" + id);
  for (const [k, i] of st.interactions) if (i.botId === id) st.interactions.delete(k);
  dropCounters(h, st, "bot:" + id);
  h.closeBotSockets(id, "Bot deleted");
  h.audit.record(actor, "bot.delete", id);
  h.broadcastAll({ type: "structure" });
}

/**
 * Someone left, was kicked or banned: their webhooks and bots go with them (tokens die, bot sockets close) and one
 * audit row says how many. `by` is whoever caused it. The caller broadcasts nothing: this sends the structure event
 * itself only when a bot (whose commands members see) was removed.
 */
export function revokeIntegrations(h: BotsHost, st: BotState, userId: string, by: string): void {
  const hooks = h.sql.exec("SELECT id FROM webhooks WHERE created_by = ?1", userId).toArray();
  const bots = h.sql.exec("SELECT id FROM bots WHERE created_by = ?1", userId).toArray();
  if (!hooks.length && !bots.length) return;
  for (const w of hooks) {
    h.sql.exec("DELETE FROM webhooks WHERE id = ?1", w.id as string);
    dropCounters(h, st, "wh:" + (w.id as string));
  }
  for (const b of bots) {
    const id = b.id as string;
    h.sql.exec("DELETE FROM bots WHERE id = ?1", id);
    h.sql.exec("DELETE FROM commands WHERE bot_id = ?1", id);
    h.sql.exec("DELETE FROM meta WHERE k = ?1", "cmdput:" + id);
    for (const [k, i] of st.interactions) if (i.botId === id) st.interactions.delete(k);
    dropCounters(h, st, "bot:" + id);
    h.closeBotSockets(id, "Creator removed");
  }
  h.audit.record(by, "integrations.revoke", userId, { webhooks: hooks.length, bots: bots.length });
  if (bots.length) h.broadcastAll({ type: "structure" });
}

/**
 * Replaces the bot's whole command list. Validated first; an identical list changes nothing and costs no write or
 * broadcast; a changed one is limited to one rewrite per `commandsCooldownMs` per bot (durable, in `meta`), then one
 * delete, at most 25 inserts and a single structure broadcast.
 */
export function putCommands(h: BotsHost, id: string, hash: string, raw: unknown): { count: number } {
  botRow(h.sql, id, hash, "commands");
  const cmds = run(() => parseCommands(raw));
  const stored = new Map(readCommands(h.sql, id).map((c) => [c.name, JSON.stringify([c.description, c.options])]));
  if (
    stored.size === cmds.length &&
    cmds.every((c) => stored.get(c.name) === JSON.stringify([c.description, c.options]))
  )
    return { count: cmds.length };
  const last = Number(metaGet(h.sql, "cmdput:" + id)) || 0;
  if (Date.now() - last < BOT_LIMITS.commandsCooldownMs)
    fail(429, "Commands were updated a moment ago. Try again in a minute.", "rate_minute");
  h.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES (?1, ?2)", "cmdput:" + id, String(Date.now()));
  h.sql.exec("DELETE FROM commands WHERE bot_id = ?1", id);
  for (const c of cmds)
    h.sql.exec(
      "INSERT INTO commands (bot_id, name, description, options) VALUES (?1, ?2, ?3, ?4)",
      id,
      c.name,
      c.description,
      JSON.stringify(c.options),
    );
  h.broadcastAll({ type: "structure" });
  return { count: cmds.length };
}

/** `POST /api/bots/messages`: a bot's own plaintext post, under the same flag and caps as a webhook. */
export async function botMessage(
  h: BotsHost,
  st: BotState,
  id: string,
  hash: string,
  body: { channelId: string; content: string },
): Promise<{ id: number }> {
  const bot = botRow(h.sql, id, hash, "post");
  creatorActive(h.sql, bot.createdBy);
  const ch = channelRow(h.sql, body.channelId);
  if (!ch) fail(404, "Not found.");
  if (!ch!.allow_plain) fail(409, "This channel only accepts encrypted messages.", "plain_off");
  await h.assertPlainAllowed();
  const who = "bot:" + id;
  checkPostCaps(h, st, who);
  const content = run(() => defangMentions(cleanContent(body.content)));
  const msg = await h.postPlain(who, body.channelId, bot.name, content);
  countPost(h, st, who);
  return { id: msg.id };
}

// ---------- slash commands ----------

const sweep = (st: BotState, now: number) => {
  if (st.interactions.size < 200) return;
  for (const [k, i] of st.interactions) if (i.exp < now) st.interactions.delete(k);
};

/**
 * A person invoked a command (socket frame `interact`). Checked here: the frame shape, `useCommands` + `send` + view
 * in that channel (a timeout strips `send`), 5 per 10 s per person, 500 per day per server, the command and its
 * options against what the bot registered. Forwarded only to a connected bot; offline is an immediate answer, never
 * queued. Nothing is stored. The bot gets the command, its options, the channel id and who ran it: no message, no keys.
 */
export async function interact(
  h: BotsHost,
  st: BotState,
  userId: string,
  username: string,
  frame: unknown,
): Promise<void> {
  const err = (code: string, command?: string) => h.sendTo(userId, { type: "interaction-error", code, command });
  const f = parseInteractFrame(frame);
  if (!f) return err("invalid");
  const perms = channelPerms(h.sql, userId, f.channelId);
  if (!channelRow(h.sql, f.channelId) || !can(perms, P.view) || !can(perms, P.send) || !can(perms, P.useCommands))
    return err("forbidden", f.command);
  if (!(await h.botsOn())) return err("off", f.command);
  const bot = h.sql.exec("SELECT id, name, scopes, created_by FROM bots WHERE id = ?1", f.botId).toArray()[0];
  const row = bot
    ? h.sql
        .exec("SELECT name, description, options FROM commands WHERE bot_id = ?1 AND name = ?2", f.botId, f.command)
        .toArray()[0]
    : undefined;
  if (!bot || !(bot.scopes as string).split(",").includes("commands") || !row) return err("unknown", f.command);
  const creator = timeoutOf(h.sql, bot.created_by as string);
  if (creator === undefined || isTimedOut(creator)) return err("off", f.command);
  let options: Record<string, OptionValue>;
  try {
    options = parseOptionValues(
      {
        name: f.command,
        description: row.description as string,
        options: JSON.parse(row.options as string),
      },
      f.options,
    );
  } catch (e) {
    if (e instanceof BotError) return err("invalid", f.command);
    throw e;
  }
  const now = Date.now();
  const hits = (st.users.get(userId) ?? []).filter((t) => now - t < BOT_LIMITS.interactWindowMs);
  if (st.users.size > 2000) st.users.clear();
  if (hits.length >= BOT_LIMITS.interactPerUser) {
    st.users.set(userId, hits);
    return err("rate_limited", f.command);
  }
  if (counter(h, st, "interact").n >= BOT_LIMITS.interactPerDayGuild) return err("rate_limited", f.command);
  const socket = h.botSockets(f.botId)[0];
  if (!socket) return err("bot_offline", f.command);
  const id = crypto.randomUUID();
  try {
    socket.send(
      JSON.stringify({
        type: "interaction",
        id,
        command: f.command,
        options,
        channelId: f.channelId,
        userId,
        username,
      }),
    );
  } catch {
    return err("bot_offline", f.command);
  }
  hits.push(now);
  st.users.set(userId, hits);
  bump(h, st, "interact");
  sweep(st, now);
  st.interactions.set(id, {
    botId: f.botId,
    userId,
    channelId: f.channelId,
    command: f.command,
    exp: now + BOT_LIMITS.interactionTtlMs,
  });
  h.sendTo(userId, { type: "interaction-sent", id, botId: f.botId, command: f.command });
}

/** `POST /api/bots/interactions/:id/response`: ephemeral goes to the invoker's sockets only; public is one plaintext post. */
export async function botRespond(
  h: BotsHost,
  st: BotState,
  botId: string,
  hash: string,
  interactionId: string,
  body: { content: string; ephemeral?: boolean },
): Promise<{ ok: true; id?: number }> {
  const bot = botRow(h.sql, botId, hash, "commands");
  creatorActive(h.sql, bot.createdBy);
  const it = st.interactions.get(interactionId);
  if (!it || it.botId !== botId || it.exp < Date.now()) {
    st.interactions.delete(interactionId);
    fail(404, "Not found.");
  }
  const content = run(() => defangMentions(cleanContent(body.content)));
  const who = "bot:" + botId;
  if (body.ephemeral) {
    if (minuteFull(st, who)) fail(429, "Posting too fast. Slow down.", "rate_minute");
    st.interactions.delete(interactionId);
    st.minute.get(who)?.push(Date.now());
    h.sendTo(it!.userId, {
      type: "interaction-response",
      id: interactionId,
      botId,
      botName: bot.name,
      command: it!.command,
      channelId: it!.channelId,
      content,
    });
    return { ok: true };
  }
  if (!bot.scopes.includes("post")) fail(403, `This bot's token has no "post" scope.`, "scope");
  const ch = channelRow(h.sql, it!.channelId);
  if (!ch) fail(404, "Not found.");
  if (!ch!.allow_plain) fail(409, "This channel only accepts encrypted messages.", "plain_off");
  await h.assertPlainAllowed();
  checkPostCaps(h, st, who);
  st.interactions.delete(interactionId);
  const msg = await h.postPlain(who, it!.channelId, bot.name, content);
  countPost(h, st, who);
  return { ok: true, id: msg.id };
}
