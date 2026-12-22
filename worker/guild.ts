import { DurableObject } from "cloudflare:workers";
import { E2E_RE } from "../shared/types";
import type { Env } from "./env";
import { addUsage, exceeded } from "./usage";

/** One instance per guild. Holds channels, ciphertext messages, reactions and read state in its own SQLite. */
export interface ChannelInfo {
  id: string;
  name: string;
  position: number;
  lastReadId: number;
  unread: number;
}

export interface GuildMessage {
  id: number;
  channelId: string;
  authorId: string;
  body: string;
  replyTo: number | null;
  createdAt: number;
  editedAt: number | null;
  reactions: Record<string, string[]>;
}

export const GUILD_LIMITS = { channels: 50, channelName: 40, reactionKinds: 20, page: 100, burst: 8 } as const;
const REFILL_MS = 1000;
const DAY_MS = 86_400_000;
const ORPHAN_MS = 3_600_000;
export const MEDIA_LIMITS = {
  chunkBytes: 4 * 1024 * 1024,
  fileBytes: 100 * 1024 * 1024,
  userDayBytes: 200 * 1024 * 1024,
  guildBytes: 2 * 1024 * 1024 * 1024,
} as const;

/** Errors cross the Durable Object RPC boundary as plain Errors, so the status travels in the message: "[403] text". */
function fail(status: number, message: string): never {
  throw new Error(`[${status}] ${message}`);
}

interface Row {
  [k: string]: SqlStorageValue;
}

/**
 * Only reachable through the Worker, which has already authenticated the user and checked guild membership
 * (404 for outsiders). A message costs 2 row writes: the row and its (channel, id) index entry.
 */
export class Guild extends DurableObject<Env> {
  private sql: SqlStorage;
  private buckets = new Map<string, { tokens: number; at: number }>();
  private typingAt = new Map<string, number>();
  /** Messages not yet added to the daily meter (flushed every 25 and when a socket closes). */
  private pendingMsgs = 0;
  private pendingPuts = 0;
  private budget: { at: number; messages: boolean; r2Puts: boolean } = { at: 0, messages: false, r2Puts: false };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS channels (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY, channel_id TEXT NOT NULL, author INTEGER NOT NULL, body TEXT NOT NULL,
          reply_to INTEGER, created_at INTEGER NOT NULL, edited_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS messages_channel ON messages(channel_id, id);
        CREATE TABLE IF NOT EXISTS authors (idx INTEGER PRIMARY KEY, user_id TEXT NOT NULL UNIQUE);
        CREATE TABLE IF NOT EXISTS uploads (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, bytes INTEGER NOT NULL, chunks INTEGER NOT NULL,
          created_at INTEGER NOT NULL, done INTEGER NOT NULL, puts INTEGER NOT NULL DEFAULT 0,
          deleted INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS reactions (message_id INTEGER PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS read_state (
          user_id TEXT NOT NULL, channel_id TEXT NOT NULL, last_read_id INTEGER NOT NULL,
          PRIMARY KEY (user_id, channel_id)
        ) WITHOUT ROWID;
      `);
    });
  }

  async init(guildId: string, firstChannel: string): Promise<void> {
    this.sql.exec("INSERT OR IGNORE INTO meta (k, v) VALUES (?1, ?2)", "guild", guildId);
    if (this.sql.exec("SELECT 1 FROM channels LIMIT 1").toArray().length) return;
    this.createChannel(firstChannel);
  }

  listChannels(userId: string): ChannelInfo[] {
    const rows = this.sql
      .exec(
        `SELECT c.id, c.name, c.position,
                COALESCE(r.last_read_id, 0) AS last_read,
                (SELECT COUNT(*) FROM (SELECT 1 FROM messages m WHERE m.channel_id = c.id AND m.id > COALESCE(r.last_read_id, 0) LIMIT 100)) AS unread
           FROM channels c LEFT JOIN read_state r ON r.channel_id = c.id AND r.user_id = ?1
          ORDER BY c.position, c.created_at`,
        userId,
      )
      .toArray();
    return rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
      position: r.position as number,
      lastReadId: r.last_read as number,
      unread: r.unread as number,
    }));
  }

  createChannel(name: string): { id: string; name: string } {
    const clean = name.trim();
    if (!clean || clean.length > GUILD_LIMITS.channelName) fail(400, "Invalid channel name.");
    const count = this.sql.exec("SELECT COUNT(*) AS n FROM channels").one().n as number;
    if (count >= GUILD_LIMITS.channels) fail(400, "This server has the maximum number of channels.");
    const id = crypto.randomUUID();
    this.sql.exec(
      "INSERT INTO channels (id, name, position, created_at) VALUES (?1, ?2, ?3, ?4)",
      id,
      clean,
      count,
      Date.now(),
    );
    return { id, name: clean };
  }

  async send(userId: string, channelId: string, body: string, replyTo: number | null): Promise<GuildMessage> {
    this.assertChannel(channelId);
    if ((await this.overBudget()).messages) fail(429, "Relay has reached today's message limit. Try again tomorrow.");
    this.take(userId);
    if (!E2E_RE.test(body)) fail(400, "Messages must be encrypted.");
    if (replyTo !== null && !this.messageRow(channelId, replyTo)) fail(400, "Reply target not found.");
    const now = Date.now();
    const id = this.sql
      .exec(
        "INSERT INTO messages (channel_id, author, body, reply_to, created_at) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id",
        channelId,
        this.authorIdx(userId),
        body,
        replyTo,
        now,
      )
      .one().id as number;
    const message = { id, channelId, authorId: userId, body, replyTo, createdAt: now, editedAt: null, reactions: {} };
    this.countMessage();
    this.broadcast({ type: "message", message });
    return message;
  }

  list(channelId: string, before: number | null, limit: number): GuildMessage[] {
    this.assertChannel(channelId);
    const n = Math.min(Math.max(1, limit), GUILD_LIMITS.page);
    const rows = this.sql
      .exec(
        `SELECT m.*, a.user_id AS author_id, r.data AS reactions FROM messages m
           JOIN authors a ON a.idx = m.author LEFT JOIN reactions r ON r.message_id = m.id
          WHERE m.channel_id = ?1 AND m.id < ?2 ORDER BY m.id DESC LIMIT ?3`,
        channelId,
        before ?? Number.MAX_SAFE_INTEGER,
        n,
      )
      .toArray();
    return rows.map(toMessage);
  }

  edit(userId: string, channelId: string, id: number, body: string): GuildMessage {
    this.take(userId);
    const row = this.ownMessage(userId, channelId, id);
    if (!E2E_RE.test(body)) fail(400, "Messages must be encrypted.");
    const now = Date.now();
    this.sql.exec("UPDATE messages SET body = ?1, edited_at = ?2 WHERE id = ?3", body, now, id);
    const message = toMessage({
      ...row,
      body,
      edited_at: now,
      reactions: this.sql.exec("SELECT data FROM reactions WHERE message_id = ?1", id).toArray()[0]?.data ?? null,
    });
    this.broadcast({ type: "edit", message });
    return message;
  }

  remove(userId: string, channelId: string, id: number): void {
    this.take(userId);
    this.ownMessage(userId, channelId, id);
    this.sql.exec("DELETE FROM messages WHERE id = ?1", id);
    this.sql.exec("DELETE FROM reactions WHERE message_id = ?1", id);
    this.broadcast({ type: "delete", channelId, id });
  }

  /** Toggles the user's reaction. All of a message's reactions live in one JSON row. */
  react(userId: string, channelId: string, id: number, emoji: string): Record<string, string[]> {
    this.take(userId);
    if (!this.messageRow(channelId, id)) fail(404, "Not found.");
    const row = this.sql.exec("SELECT data FROM reactions WHERE message_id = ?1", id).toArray()[0];
    const data: Record<string, string[]> = row ? JSON.parse(row.data as string) : {};
    const users = new Set(data[emoji] ?? []);
    if (users.has(userId)) users.delete(userId);
    else {
      if (!(emoji in data) && Object.keys(data).length >= GUILD_LIMITS.reactionKinds) {
        fail(400, "Too many different reactions on this message.");
      }
      users.add(userId);
    }
    if (users.size) data[emoji] = [...users].sort();
    else delete data[emoji];
    if (Object.keys(data).length) {
      this.sql.exec(
        "INSERT INTO reactions (message_id, data) VALUES (?1, ?2) ON CONFLICT(message_id) DO UPDATE SET data = ?2",
        id,
        JSON.stringify(data),
      );
    } else this.sql.exec("DELETE FROM reactions WHERE message_id = ?1", id);
    this.broadcast({ type: "reactions", channelId, id, reactions: data });
    return data;
  }

  /** Never moves backwards, and writes nothing when nothing changed. */
  markRead(userId: string, channelId: string, messageId: number): number {
    this.assertChannel(channelId);
    this.sql.exec(
      `INSERT INTO read_state (user_id, channel_id, last_read_id) VALUES (?1, ?2, ?3)
       ON CONFLICT(user_id, channel_id) DO UPDATE SET last_read_id = ?3 WHERE last_read_id < ?3`,
      userId,
      channelId,
      messageId,
    );
    return this.sql
      .exec("SELECT last_read_id AS n FROM read_state WHERE user_id = ?1 AND channel_id = ?2", userId, channelId)
      .one().n as number;
  }

  // ---------- Encrypted media ledger (the bytes live in R2) ----------

  /** Reserves quota for a file the client will upload as `chunks` encrypted chunks. Writes one ledger row. */
  async reserveUpload(userId: string, size: number, chunks: number): Promise<string> {
    if ((await this.overBudget()).r2Puts) fail(429, "Relay has reached today's upload limit. Try again tomorrow.");
    if (!Number.isInteger(size) || size < 1 || size > MEDIA_LIMITS.fileBytes) fail(400, "That file is too large.");
    if (chunks !== Math.ceil(size / MEDIA_LIMITS.chunkBytes)) fail(400, "Wrong number of chunks.");
    const now = Date.now();
    const day = this.sql
      .exec(
        "SELECT COALESCE(SUM(bytes), 0) AS n FROM uploads WHERE user_id = ?1 AND created_at > ?2",
        userId,
        now - DAY_MS,
      )
      .one().n as number;
    if (day + size > MEDIA_LIMITS.userDayBytes) fail(429, "You've reached today's upload limit.");
    const total = this.sql.exec("SELECT COALESCE(SUM(bytes), 0) AS n FROM uploads WHERE deleted = 0").one().n as number;
    if (total + size > MEDIA_LIMITS.guildBytes) fail(400, "This server is out of media space.");
    const id = crypto.randomUUID();
    this.sql.exec(
      "INSERT INTO uploads (id, user_id, bytes, chunks, created_at, done) VALUES (?1, ?2, ?3, ?4, ?5, 0)",
      id,
      userId,
      size,
      chunks,
      now,
    );
    this.ctx.waitUntil(addUsage(this.env, { uploadBytes: size }).catch(() => undefined));
    await this.armSweep(now + ORPHAN_MS);
    return id;
  }

  /**
   * May this person write chunk `n` of this upload right now? Returns the most bytes that chunk may hold (the
   * reservation bounds it) and counts the attempt: at most `chunks + 2` PUTs per upload, so re-PUTs cannot burn R2 writes.
   */
  chunkAllowed(userId: string, uploadId: string, n: number): number {
    const u = this.upload(uploadId);
    if (!u || u.user_id !== userId || u.done || u.deleted || n >= (u.chunks as number)) fail(404, "Not found.");
    if ((u!.puts as number) >= (u!.chunks as number) + 2) fail(429, "Too many attempts for this upload.");
    this.sql.exec("UPDATE uploads SET puts = puts + 1 WHERE id = ?1", uploadId);
    this.pendingPuts++;
    const rest = (u!.bytes as number) - n * MEDIA_LIMITS.chunkBytes;
    return Math.min(MEDIA_LIMITS.chunkBytes, Math.max(1, rest)) + 16;
  }

  /** After the (streamed) put: if the upload was finished or removed meanwhile, the object must not stay. */
  stillWritable(uploadId: string): boolean {
    const u = this.upload(uploadId);
    return !!u && !u.done && !u.deleted;
  }

  async completeUpload(guildId: string, userId: string, uploadId: string): Promise<void> {
    const u = this.upload(uploadId);
    if (!u || u.user_id !== userId || u.done || u.deleted) fail(404, "Not found.");
    let total = 0;
    for (let n = 0; n < (u!.chunks as number); n++) {
      const head = await this.env.MEDIA.head(`${guildId}/${uploadId}/${n}`);
      if (!head) fail(400, "A chunk is missing.");
      total += head!.size;
    }
    if (total > (u!.bytes as number) + (u!.chunks as number) * 16) {
      await this.dropUpload(guildId, uploadId);
      fail(400, "The upload is larger than reserved.");
    }
    const done = this.sql.exec(
      "UPDATE uploads SET done = 1, bytes = ?2 WHERE id = ?1 AND done = 0 AND deleted = 0",
      uploadId,
      total,
    );
    if (done.rowsWritten === 0) fail(404, "Not found.");
  }

  /** The R2 key to serve, only for finished uploads. */
  readableKey(guildId: string, uploadId: string, n: number): string {
    const u = this.upload(uploadId);
    if (!u || !u.done || u.deleted || n >= (u.chunks as number)) fail(404, "Not found.");
    return `${guildId}/${uploadId}/${n}`;
  }

  async deleteUpload(guildId: string, userId: string, uploadId: string): Promise<void> {
    const u = this.upload(uploadId);
    if (!u || u.user_id !== userId || u.deleted) fail(404, "Not found.");
    await this.dropUpload(guildId, uploadId);
  }

  /**
   * Unfinished uploads older than an hour are deleted by key in one R2 call. Their rows stay as tombstones for a
   * day (so reserving and abandoning cannot reset the daily quota), then are purged. Re-arms only while rows wait.
   */
  async alarm(): Promise<void> {
    const guildId = this.sql.exec("SELECT v FROM meta WHERE k = 'guild'").toArray()[0]?.v as string | undefined;
    const now = Date.now();
    const old = this.sql
      .exec(
        "SELECT id, chunks FROM uploads WHERE done = 0 AND deleted = 0 AND created_at < ?1 LIMIT 100",
        now - ORPHAN_MS,
      )
      .toArray();
    if (guildId && old.length) {
      const keys = old.flatMap((u) => Array.from({ length: u.chunks as number }, (_, n) => `${guildId}/${u.id}/${n}`));
      for (let i = 0; i < keys.length; i += 1000) await this.env.MEDIA.delete(keys.slice(i, i + 1000));
      for (const u of old) this.sql.exec("UPDATE uploads SET deleted = 1 WHERE id = ?1", u.id);
    }
    this.sql.exec("DELETE FROM uploads WHERE deleted = 1 AND created_at < ?1", now - DAY_MS);
    const next = this.sql
      .exec(
        "SELECT MIN(CASE WHEN deleted = 1 THEN created_at + ?1 ELSE created_at + ?2 END) AS t FROM uploads WHERE (deleted = 1) OR (done = 0)",
        DAY_MS,
        ORPHAN_MS,
      )
      .one().t as number | null;
    if (next) await this.ctx.storage.setAlarm(Math.max(next, now) + 1000);
  }

  private upload(id: string): Row | undefined {
    return this.sql.exec("SELECT * FROM uploads WHERE id = ?1", id).toArray()[0];
  }

  private async dropUpload(guildId: string, uploadId: string): Promise<void> {
    const u = this.upload(uploadId);
    if (!u) return;
    await this.env.MEDIA.delete(Array.from({ length: u.chunks as number }, (_, n) => `${guildId}/${uploadId}/${n}`));
    this.sql.exec("UPDATE uploads SET deleted = 1 WHERE id = ?1", uploadId);
    await this.armSweep(Date.now() + DAY_MS);
  }

  private async armSweep(at: number): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(at + 1000);
  }

  // ---------- Your data: export, leave, delete ----------

  /** Everything this person wrote here (ciphertext) plus their read state. Scans at most 20,000 rows. */
  exportFor(userId: string): { messages: Omit<GuildMessage, "reactions">[] } {
    const idx = this.sql.exec("SELECT idx FROM authors WHERE user_id = ?1", userId).toArray()[0]?.idx;
    if (idx === undefined) return { messages: [] };
    const rows = this.sql.exec("SELECT * FROM messages WHERE author = ?1 ORDER BY id LIMIT 20000", idx).toArray();
    return {
      messages: rows.map((r) => ({
        id: r.id as number,
        channelId: r.channel_id as string,
        authorId: userId,
        body: r.body as string,
        replyTo: (r.reply_to as number | null) ?? null,
        createdAt: r.created_at as number,
        editedAt: (r.edited_at as number | null) ?? null,
      })),
    };
  }

  /**
   * The person is gone: their messages stay (the conversation must still read) but point at "deleted:N", with one
   * write. Their reactions, read state and uploads are removed.
   */
  async anonymize(guildId: string, userId: string): Promise<void> {
    this.closeSockets(userId);
    this.sql.exec("UPDATE authors SET user_id = 'deleted:' || idx WHERE user_id = ?1", userId);
    this.sql.exec("DELETE FROM read_state WHERE user_id = ?1", userId);
    for (const r of this.sql
      .exec("SELECT message_id, data FROM reactions WHERE instr(data, ?1) > 0", userId)
      .toArray()) {
      const data = JSON.parse(r.data as string) as Record<string, string[]>;
      for (const e of Object.keys(data)) {
        data[e] = data[e].filter((u) => u !== userId);
        if (!data[e].length) delete data[e];
      }
      if (Object.keys(data).length)
        this.sql.exec("UPDATE reactions SET data = ?2 WHERE message_id = ?1", r.message_id, JSON.stringify(data));
      else this.sql.exec("DELETE FROM reactions WHERE message_id = ?1", r.message_id);
    }
    for (const u of this.sql.exec("SELECT id FROM uploads WHERE user_id = ?1", userId).toArray()) {
      await this.dropUpload(guildId, u.id as string);
    }
  }

  /** The guild is deleted (last member left): every chunk and the whole database go. */
  async destroy(guildId: string): Promise<void> {
    this.closeSockets();
    const keys = this.sql
      .exec("SELECT id, chunks FROM uploads")
      .toArray()
      .flatMap((u) => Array.from({ length: u.chunks as number }, (_, n) => `${guildId}/${u.id}/${n}`));
    for (let i = 0; i < keys.length; i += 1000) await this.env.MEDIA.delete(keys.slice(i, i + 1000));
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  /** Closes the sockets of one person (or everyone) so they stop receiving this guild's events. */
  private closeSockets(userId?: string): void {
    for (const ws of this.ctx.getWebSockets()) {
      if (userId && (ws.deserializeAttachment() as { userId?: string } | null)?.userId !== userId) continue;
      try {
        ws.close(1008, "Removed");
      } catch {
        /* already closing */
      }
    }
  }

  private authorIdx(userId: string): number {
    this.sql.exec("INSERT OR IGNORE INTO authors (user_id) VALUES (?1)", userId);
    return this.sql.exec("SELECT idx FROM authors WHERE user_id = ?1", userId).one().idx as number;
  }

  // ---------- Live events (hibernating sockets) ----------

  /** Socket upgrade. The Worker has already authenticated the user and checked membership. */
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("Expected WebSocket", { status: 426 });
    const userId = request.headers.get("X-User-Id");
    if (!userId) return new Response("Not found", { status: 404 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ userId });
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Only typing is accepted from clients (relayed, never stored, at most one per 2 s); messages go through HTTP. */
  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void {
    const me = (ws.deserializeAttachment() as { userId: string } | null)?.userId;
    if (!me || typeof raw !== "string" || raw.length > 200) return;
    let data: { type?: unknown; channelId?: unknown };
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (data.type !== "typing" || typeof data.channelId !== "string") return;
    const now = Date.now();
    if (now - (this.typingAt.get(me) ?? 0) < 2000) return;
    this.typingAt.set(me, now);
    this.broadcast({ type: "typing", channelId: data.channelId, userId: me }, me);
  }

  webSocketClose(ws: WebSocket, code: number): void {
    this.ctx.waitUntil(this.flushUsage());
    // 1005, 1006 and 1015 are reserved: they can be reported but never sent in a close frame.
    ws.close(code === 1005 || code === 1006 || code === 1015 ? 1000 : code);
  }

  private broadcast(event: object, exceptUserId?: string): void {
    const text = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      if (exceptUserId && (ws.deserializeAttachment() as { userId?: string } | null)?.userId === exceptUserId) continue;
      try {
        ws.send(text);
      } catch {
        /* closing */
      }
    }
  }

  /** The free-plan day budget is a hard stop, not just a warning. Checked against D1 at most once a minute. */
  private async overBudget(): Promise<{ messages: boolean; r2Puts: boolean }> {
    const now = Date.now();
    if (now - this.budget.at > 60_000) {
      this.budget = { at: now, ...(await exceeded(this.env).catch(() => ({ messages: false, r2Puts: false }))) };
    }
    return this.budget;
  }

  private countMessage(): void {
    if (++this.pendingMsgs + this.pendingPuts >= 25) this.ctx.waitUntil(this.flushUsage());
  }

  private async flushUsage(): Promise<void> {
    const messages = this.pendingMsgs;
    const r2Puts = this.pendingPuts;
    if (!messages && !r2Puts) return;
    this.pendingMsgs = 0;
    this.pendingPuts = 0;
    await addUsage(this.env, { messages, r2Puts }).catch(() => {
      this.pendingMsgs += messages;
      this.pendingPuts += r2Puts;
    });
  }

  private assertChannel(channelId: string): void {
    if (!this.sql.exec("SELECT 1 FROM channels WHERE id = ?1", channelId).toArray().length) {
      fail(404, "Not found.");
    }
  }

  private messageRow(channelId: string, id: number): Row | undefined {
    return this.sql
      .exec(
        "SELECT m.*, a.user_id AS author_id FROM messages m JOIN authors a ON a.idx = m.author WHERE m.id = ?1 AND m.channel_id = ?2",
        id,
        channelId,
      )
      .toArray()[0];
  }

  private ownMessage(userId: string, channelId: string, id: number): Row {
    const row = this.messageRow(channelId, id);
    if (!row) fail(404, "Not found.");
    if (row.author_id !== userId) fail(403, "You can only change your own messages.");
    return row;
  }

  /** Token bucket in memory: bursts of 8, one more per second. */
  private take(userId: string): void {
    const now = Date.now();
    const b = this.buckets.get(userId) ?? { tokens: GUILD_LIMITS.burst, at: now };
    b.tokens = Math.min(GUILD_LIMITS.burst, b.tokens + (now - b.at) / REFILL_MS);
    b.at = now;
    if (b.tokens < 1) fail(429, "You're sending messages too fast.");
    b.tokens -= 1;
    this.buckets.set(userId, b);
  }
}

function toMessage(r: Row): GuildMessage {
  return {
    id: r.id as number,
    channelId: r.channel_id as string,
    authorId: r.author_id as string,
    body: r.body as string,
    replyTo: (r.reply_to as number | null) ?? null,
    createdAt: r.created_at as number,
    editedAt: (r.edited_at as number | null) ?? null,
    reactions: r.reactions ? JSON.parse(r.reactions as string) : {},
  };
}

/**
 * Client errors (4xx) must not surface as uncaught Durable Object exceptions: they would flood the logs and the
 * error metrics. Every public method turns "[status] message" errors into a marker value that the Worker's `call()`
 * (worker/guilds.ts) turns back into an HttpError. Real bugs still throw.
 */
export const GUILD_ERROR = "__guildError";
const RPC_METHODS = [
  "init",
  "listChannels",
  "createChannel",
  "send",
  "list",
  "edit",
  "remove",
  "react",
  "markRead",
  "reserveUpload",
  "chunkAllowed",
  "stillWritable",
  "completeUpload",
  "readableKey",
  "deleteUpload",
  "exportFor",
  "anonymize",
  "destroy",
] as const;
for (const name of RPC_METHODS) {
  const original = Guild.prototype[name] as (...args: unknown[]) => unknown;
  (Guild.prototype as unknown as Record<string, unknown>)[name] = async function (this: Guild, ...args: unknown[]) {
    try {
      return await original.apply(this, args);
    } catch (err) {
      const m = err instanceof Error ? err.message.match(/^\[(\d{3})\] (.*)$/) : null;
      if (m) return { [GUILD_ERROR]: [Number(m[1]), m[2]] };
      throw err;
    }
  };
}
