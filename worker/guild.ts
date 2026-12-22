import { DurableObject } from "cloudflare:workers";
import { E2E_RE } from "../shared/types";
import type { Env } from "./env";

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
          id INTEGER PRIMARY KEY, channel_id TEXT NOT NULL, author_id TEXT NOT NULL, body TEXT NOT NULL,
          reply_to INTEGER, created_at INTEGER NOT NULL, edited_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS messages_channel ON messages(channel_id, id);
        CREATE TABLE IF NOT EXISTS reactions (message_id INTEGER PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS read_state (
          user_id TEXT NOT NULL, channel_id TEXT NOT NULL, last_read_id INTEGER NOT NULL,
          PRIMARY KEY (user_id, channel_id)
        ) WITHOUT ROWID;
      `);
    });
  }

  async init(firstChannel: string): Promise<void> {
    if (this.sql.exec("SELECT 1 FROM channels LIMIT 1").toArray().length) return;
    this.createChannel(firstChannel);
  }

  listChannels(userId: string): ChannelInfo[] {
    const rows = this.sql
      .exec(
        `SELECT c.id, c.name, c.position,
                COALESCE(r.last_read_id, 0) AS last_read,
                (SELECT COUNT(*) FROM messages m WHERE m.channel_id = c.id AND m.id > COALESCE(r.last_read_id, 0)) AS unread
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

  send(userId: string, channelId: string, body: string, replyTo: number | null): GuildMessage {
    this.assertChannel(channelId);
    this.take(userId);
    if (!E2E_RE.test(body)) fail(400, "Messages must be encrypted.");
    if (replyTo !== null && !this.messageRow(channelId, replyTo)) fail(400, "Reply target not found.");
    const now = Date.now();
    const id = this.sql
      .exec(
        "INSERT INTO messages (channel_id, author_id, body, reply_to, created_at) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id",
        channelId,
        userId,
        body,
        replyTo,
        now,
      )
      .one().id as number;
    const message = { id, channelId, authorId: userId, body, replyTo, createdAt: now, editedAt: null, reactions: {} };
    this.broadcast({ type: "message", message });
    return message;
  }

  list(channelId: string, before: number | null, limit: number): GuildMessage[] {
    this.assertChannel(channelId);
    const n = Math.min(Math.max(1, limit), GUILD_LIMITS.page);
    const rows = this.sql
      .exec(
        `SELECT m.*, r.data AS reactions FROM messages m LEFT JOIN reactions r ON r.message_id = m.id
          WHERE m.channel_id = ?1 AND m.id < ?2 ORDER BY m.id DESC LIMIT ?3`,
        channelId,
        before ?? Number.MAX_SAFE_INTEGER,
        n,
      )
      .toArray();
    return rows.map(toMessage);
  }

  edit(userId: string, channelId: string, id: number, body: string): GuildMessage {
    const row = this.ownMessage(userId, channelId, id);
    if (!E2E_RE.test(body)) fail(400, "Messages must be encrypted.");
    const now = Date.now();
    this.sql.exec("UPDATE messages SET body = ?1, edited_at = ?2 WHERE id = ?3", body, now, id);
    const message = toMessage({ ...row, body, edited_at: now });
    this.broadcast({ type: "edit", message });
    return message;
  }

  remove(userId: string, channelId: string, id: number): void {
    this.ownMessage(userId, channelId, id);
    this.sql.exec("DELETE FROM messages WHERE id = ?1", id);
    this.sql.exec("DELETE FROM reactions WHERE message_id = ?1", id);
    this.broadcast({ type: "delete", channelId, id });
  }

  /** Toggles the user's reaction. All of a message's reactions live in one JSON row. */
  react(userId: string, channelId: string, id: number, emoji: string): Record<string, string[]> {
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
    ws.close(code === 1005 ? 1000 : code);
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

  private assertChannel(channelId: string): void {
    if (!this.sql.exec("SELECT 1 FROM channels WHERE id = ?1", channelId).toArray().length) {
      fail(404, "Not found.");
    }
  }

  private messageRow(channelId: string, id: number): Row | undefined {
    return this.sql.exec("SELECT * FROM messages WHERE id = ?1 AND channel_id = ?2", id, channelId).toArray()[0];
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
