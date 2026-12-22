import { DurableObject } from "cloudflare:workers";
import { foldName } from "../shared/profile";
import { HEX_COLOR_RE } from "../shared/types/colors";
import { E2E_RE } from "../shared/types";
import {
  CHANNEL_TYPES,
  type ChannelInfo,
  type ChannelType,
  type GuildMessage,
  type MessageMentions,
  type NewChannel,
  type SealInput,
  type SealRow,
  type Structure,
} from "../shared/types/guilds";
import {
  ALL,
  can,
  canEditRole,
  compute,
  outranks,
  P,
  withTimeout,
  type ChannelOverrides,
  type MemberContext,
  type PermissionName,
} from "../shared/permissions";
import {
  channelPerms,
  DEFAULT_EVERYONE_PERMS,
  EVERYONE,
  isMember,
  memberContext,
  metaGet,
  overridesFor,
  role,
  serverPerms,
  ensureStructureSchema,
  isTimedOut,
  timeoutOf,
  viewers,
} from "./guild-structure";
import { AuditLog } from "./guild-audit";
import {
  authBot,
  BotState,
  botMessage,
  botRespond,
  botsForStructure,
  createBot,
  createWebhook,
  deleteBot,
  deleteWebhook,
  ensureBotSchema,
  hookPost,
  interact,
  listBots,
  listWebhooks,
  putCommands,
  revokeIntegrations,
  rotateBot,
  rotateWebhook,
  type BotsHost,
} from "./guild-bots";
import { BOT_LIMITS, isIntegrationAuthor } from "../shared/bots";
import { automodForStructure, automodGate, AutomodState, setAutomod } from "./guild-automod";
import { recordInvite, serverSettings, setServerSettings } from "./guild-settings";
import {
  banMember,
  bulkDelete,
  checkBan,
  checkKick,
  createReport,
  ensureReports,
  handleReport,
  keyCheckOf,
  kickMember,
  liftTimeout,
  listReports,
  markRotatePending,
  ModState,
  noteModDelete,
  recordUnban,
  rejectedUploader,
  rejectSeal,
  setKeyCheck,
  timeoutMember,
  type ModHost,
} from "./guild-mod";
import type { AuditAction, ReportAction, ReportReason, ReportStatus } from "../shared/moderation";
import type { Env } from "./env";
import { addUsage, DAILY_BUDGET, exceeded, MONTHLY_VOICE_KB } from "./usage";
import { VIDEO_TICK_MS, VOICE_MEDIA_FRAME_MAX, VoiceHub, type Attachment } from "./guild-voice";
import { createRealtime, voiceConfigured } from "./realtime";
import { dropPrefs, ensurePushSchema, getPrefs, GuildPush, savePrefs } from "./guild-push";
import { DEFAULT_PUSH_PREFS, type PushPrefs } from "../shared/push";

export { CHANNEL_TYPES };
export type { ChannelInfo, ChannelType, GuildMessage, NewChannel, SealInput, SealRow, Structure };

/** Sockets one person may hold open to one server; frames one socket may send per window before it is closed. */
const MAX_SOCKETS_PER_USER = 10;
const FRAME_WINDOW_MS = 10_000;
const FRAME_BURST = 300;
const GUILD_LIMITS = {
  channels: 50,
  channelName: 40,
  reactionKinds: 20,
  page: 100,
  burst: 8,
  mentionUsers: 10,
  mentionRoles: 5,
  pins: 50,
  slowMax: 21600,
} as const;
const REFILL_MS = 1000;
const ROTATE_MIN_MS = 60_000;
const MAX_SEALS = 100;
const DAY_MS = 86_400_000;
const ORPHAN_MS = 3_600_000;
export const MEDIA_LIMITS = {
  chunkBytes: 4 * 1024 * 1024,
  fileBytes: 100 * 1024 * 1024,
  userDayBytes: 200 * 1024 * 1024,
  guildBytes: 2 * 1024 * 1024 * 1024,
} as const;

/** Errors cross the Durable Object RPC boundary as plain Errors, so the status travels in the message: "[403] text". */
function fail(status: number, message: string, code?: string): never {
  throw new Error(`[${status}${code ? `|${code}` : ""}] ${message}`);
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
  /**
   * Slow mode fast path: "channel:user" -> last send (ms). In memory, so it is lost when the Durable Object
   * hibernates; on a miss the last send is read back from the messages table (reads only, zero writes).
   */
  private lastSend = new Map<string, number>();
  /** Messages not yet added to the daily meter (flushed every 25 and when a socket closes). */
  private pendingMsgs = 0;
  private pendingPuts = 0;
  private budget = {
    at: 0,
    messages: false,
    r2Puts: false,
    voice: false,
    plain: false,
    botsOff: false,
    pushCapped: false,
    /** Voice+video kB (today / last 30 days) as of `at`, including what this object had not flushed yet. */
    dayKb: 0,
    monthKb: 0,
    /** voice.totalKb at `at`: later accrual is added on top, so the cache never lags this object's own usage. */
    totalAt: 0,
  };
  private voice!: VoiceHub;
  private audit!: AuditLog;
  private modState = new ModState();
  private automodState = new AutomodState();
  private host: ModHost | undefined;
  private botState = new BotState();
  private botsHostCache: BotsHost | undefined;
  /** Plaintext posts (webhooks, bots) not yet added to the daily meter. Flushed with the message counter. */
  private pendingPlain = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS channels (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL, created_at INTEGER NOT NULL,
          category_id TEXT, type TEXT NOT NULL DEFAULT 'text', topic TEXT NOT NULL DEFAULT '',
          private INTEGER NOT NULL DEFAULT 0, epoch INTEGER NOT NULL DEFAULT 1, rotated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY, channel_id TEXT NOT NULL, author INTEGER NOT NULL, body TEXT NOT NULL,
          reply_to INTEGER, created_at INTEGER NOT NULL, edited_at INTEGER,
          epoch INTEGER NOT NULL DEFAULT 1, client_id TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS messages_channel ON messages(channel_id, id);
        CREATE TABLE IF NOT EXISTS expiry (message_id INTEGER PRIMARY KEY, channel_id TEXT NOT NULL, at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS expiry_at ON expiry(at);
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
      // The quota ledger keeps what was reserved; `bytes` shrinks to the stored size on completion (storage accounting).
      if (
        !this.sql
          .exec("PRAGMA table_info(uploads)")
          .toArray()
          .some((c) => c.name === "reserved")
      ) {
        this.sql.exec("ALTER TABLE uploads ADD COLUMN reserved INTEGER NOT NULL DEFAULT 0");
      }
      ensureStructureSchema(this.sql);
      ensureReports(this.sql);
      ensureBotSchema(this.sql);
      ensurePushSchema(this.sql);
      this.push = new GuildPush(this.sql, this.env, {
        guildId: () => metaGet(this.sql, "guild"),
        online: () => {
          const ids = new Set<string>();
          for (const ws of this.ctx.getWebSockets()) {
            const a = ws.deserializeAttachment() as { userId?: string; botId?: string } | null;
            if (a?.userId && !a.botId) ids.add(a.userId);
          }
          return ids;
        },
        capped: async () => (await this.overBudget()).pushCapped,
      });
      this.audit = new AuditLog(this.sql);
      this.voice = new VoiceHub({
        ctx,
        sql: this.sql,
        env,
        broadcastTo: (c, e) => this.broadcastTo(c, e),
        sendTo: (u, e) => this.sendTo(u, e),
        budget: async (force) => {
          await this.overBudget(force);
          return this.voiceBudget();
        },
        flush: () => this.ctx.waitUntil(this.flushUsage()),
        flushNow: () => this.flushUsage(),
        closeTracks: (sessionId, mids) => {
          if (!voiceConfigured(this.env)) return;
          this.ctx.waitUntil(
            createRealtime(this.env)
              .forceClose(sessionId, mids)
              .then(
                () => undefined,
                () => undefined,
              ),
          );
        },
      });
      // Seats left behind by an eviction or deploy get a grace period, then the alarm drops them.
      if (this.voice.reconcileOnWake()) await this.schedule();
    });
  }

  // ---------- Setup and members ----------

  /** Creates the guild: @everyone, the owner, and the first channel with its epoch-1 key seals. */
  async init(guildId: string, ownerId: string, first: NewChannel): Promise<void> {
    if (metaGet(this.sql, "guild")) return;
    this.sql.exec("INSERT INTO meta (k, v) VALUES ('guild', ?1), ('owner', ?2)", guildId, ownerId);
    this.sql.exec(
      "INSERT INTO roles (id, name, color, position, perms) VALUES (?1, '@everyone', NULL, 0, ?2)",
      EVERYONE,
      DEFAULT_EVERYONE_PERMS,
    );
    this.sql.exec("INSERT INTO members (user_id, joined_at) VALUES (?1, ?2)", ownerId, Date.now());
    this.insertChannel(first, first.seals);
  }

  /** The owner hands the server to another member (who keeps their roles). */
  setOwner(actor: string, newOwner: string): void {
    if (metaGet(this.sql, "owner") !== actor) fail(403, "Only the server owner can do that.");
    if (!isMember(this.sql, newOwner)) fail(404, "Not found.");
    this.sql.exec("UPDATE meta SET v = ?1 WHERE k = 'owner'", newOwner);
    this.audit.record(actor, "owner.set", newOwner);
    this.broadcastAll({ type: "structure" });
  }

  addMember(userId: string): void {
    const now = Date.now();
    this.sql.exec("INSERT OR IGNORE INTO members (user_id, joined_at) VALUES (?1, ?2)", userId, now);
    // A timeout survives leaving: whoever left while timed out comes back with the rest of it.
    const left = metaGet(this.sql, "tmo:" + userId);
    if (left !== undefined) {
      this.sql.exec("DELETE FROM meta WHERE k = ?1", "tmo:" + userId);
      if (Number(left) > now)
        this.sql.exec("UPDATE members SET timeout_until = ?2 WHERE user_id = ?1", userId, Number(left));
    }
    this.broadcastAll({ type: "member-join", userId });
  }

  /** The person left, was kicked or banned. Their roles, read state and sockets go; clients rotate channel keys. */
  removeMember(userId: string): void {
    this.dropMember(userId, userId);
  }

  /**
   * The unwrapped body (the RPC wrapper turns thrown errors into values, so internal callers use this). `by` is who
   * caused it. Also: their webhooks and bots are revoked, and a running timeout is remembered for a return.
   */
  private dropMember(userId: string, by: string): void {
    if (metaGet(this.sql, "owner") === userId) fail(400, "The owner cannot leave. Hand the server over first.");
    // Every channel they could read needs a fresh key (flag first: after the delete they can no longer be asked).
    markRotatePending(
      this.sql,
      this.sql
        .exec("SELECT id FROM channels")
        .toArray()
        .map((c) => c.id as string)
        .filter((id) => can(channelPerms(this.sql, userId, id), P.view)),
    );
    const until = timeoutOf(this.sql, userId);
    const now = Date.now();
    // Expired leftovers go in the same burst, so these rows never pile up.
    this.sql.exec("DELETE FROM meta WHERE k LIKE 'tmo:%' AND CAST(v AS INTEGER) <= ?1", now);
    if (isTimedOut(until, now))
      this.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES (?1, ?2)", "tmo:" + userId, String(until));
    revokeIntegrations(this.botsHost(), this.botState, userId, by);
    this.sql.exec("DELETE FROM members WHERE user_id = ?1", userId);
    this.sql.exec("DELETE FROM member_roles WHERE user_id = ?1", userId);
    this.sql.exec("DELETE FROM read_state WHERE user_id = ?1", userId);
    this.sql.exec("DELETE FROM mentions WHERE user_id = ?1", userId);
    dropPrefs(this.sql, userId);
    // Seals made for them stay out of reach if they come back: a returning member is a joiner (current epoch only).
    this.sql.exec("DELETE FROM channel_keys WHERE recipient = ?1", userId);
    this.voice.leave(userId, "removed");
    this.closeSockets(userId);
    this.broadcastAll({ type: "member-leave", userId });
  }

  /** Throws unless `actor` holds `need` at server level, and (when given) outranks `target`. */
  authorize(actor: string, need: PermissionName, target?: string): void {
    this.check(actor, need, target);
  }

  /** Management actions that read raw role bits: a timed-out member (not an admin or the owner) has no power at all. */
  private active(actor: string): MemberContext {
    const ctx = this.member(actor);
    if (isTimedOut(timeoutOf(this.sql, actor)) && !can(compute(ctx, []), P.admin)) fail(403, "You're timed out.");
    return ctx;
  }

  private check(actor: string, need: PermissionName, target?: string): void {
    const ctx = this.member(actor);
    const mine = withTimeout(compute(ctx, []), isTimedOut(timeoutOf(this.sql, actor)));
    if (!can(mine, P[need])) fail(403, "You don't have permission to do that.");
    if (target) {
      if (!isMember(this.sql, target)) fail(404, "Not found.");
      const other = memberContext(this.sql, target);
      if (!outranks(ctx, other)) fail(403, "You can't do that to someone with an equal or higher role.");
    }
  }

  /**
   * Sets or clears a nickname. Yourself: always. Someone else: manageRoles AND you outrank them (owner exempt).
   * The Worker has already sanitised the text and run the impersonation check (names live in D1, not here).
   */
  setNickname(actor: string, target: string, nickname: string | null): void {
    if (target === actor) this.member(actor);
    else this.check(actor, "manageRoles", target);
    if (!isMember(this.sql, target)) fail(404, "Not found.");
    if (nickname !== null) {
      // The Worker checked usernames and display names (D1); the nickname-vs-nickname race is closed here, where writes
      // are serialised: two requests that passed the Worker check at once cannot both keep the same folded name.
      const key = foldName(nickname);
      for (const r of this.sql
        .exec("SELECT nickname FROM members WHERE nickname IS NOT NULL AND user_id != ?1", target)
        .toArray())
        if (foldName(r.nickname as string) === key)
          throw new Error("[409|nickname_taken] Someone in this server already uses that name.");
    }
    this.sql.exec("UPDATE members SET nickname = ?2 WHERE user_id = ?1", target, nickname);
    if (target !== actor) this.audit.record(actor, "member.nickname", target);
    this.broadcastAll({ type: "member-nick", userId: target, nickname });
  }

  members(actor: string): {
    userId: string;
    joinedAt: number;
    roleIds: string[];
    nickname: string | null;
    timeoutUntil: number | null;
  }[] {
    this.member(actor);
    const roles = new Map<string, string[]>();
    for (const r of this.sql.exec("SELECT user_id, role_id FROM member_roles").toArray()) {
      const list = roles.get(r.user_id as string) ?? [];
      list.push(r.role_id as string);
      roles.set(r.user_id as string, list);
    }
    return this.sql
      .exec("SELECT user_id, joined_at, nickname, timeout_until FROM members ORDER BY joined_at")
      .toArray()
      .map((r) => ({
        userId: r.user_id as string,
        joinedAt: r.joined_at as number,
        roleIds: roles.get(r.user_id as string) ?? [],
        nickname: (r.nickname as string | null) ?? null,
        timeoutUntil: isTimedOut(r.timeout_until as number | null) ? (r.timeout_until as number) : null,
      }));
  }

  /** Everything the sidebar needs, filtered to what this person may see. */
  async structure(actor: string): Promise<Structure> {
    const ctx = this.member(actor);
    const until = timeoutOf(this.sql, actor);
    return {
      me: {
        perms: withTimeout(compute(ctx, []), isTimedOut(until)),
        roleIds: ctx.roles.map((r) => r.id),
        isOwner: ctx.isOwner,
        timeoutUntil: isTimedOut(until) ? (until as number) : null,
      },
      channels: (await this.listChannels(actor)) as ChannelInfo[],
      automod: automodForStructure(this.sql, this.automodState),
      settings: serverSettings(this.sql),
      ...this.botsOf(),
      categories: this.sql
        .exec("SELECT id, name, position FROM categories ORDER BY position, name")
        .toArray()
        .map((c) => ({ id: c.id as string, name: c.name as string, position: c.position as number })),
      roles: this.sql
        .exec("SELECT id, name, color, position, perms FROM roles ORDER BY position DESC")
        .toArray()
        .map((r) => ({
          id: r.id as string,
          name: r.name as string,
          color: (r.color as string | null) ?? null,
          position: r.position as number,
          perms: r.perms as number,
        })),
    };
  }

  // ---------- Channels, categories ----------

  listChannels(userId: string): ChannelInfo[] {
    this.member(userId);
    const rows = this.sql
      .exec(
        `SELECT c.id, c.name, c.position, c.category_id, c.type, c.topic, c.private, c.epoch, c.slow_mode, c.rotate_pending, c.allow_plain,
                COALESCE(r.last_read_id, 0) AS last_read
           FROM channels c LEFT JOIN read_state r ON r.channel_id = c.id AND r.user_id = ?1
          ORDER BY c.position, c.created_at`,
        userId,
      )
      .toArray();
    const out: ChannelInfo[] = [];
    for (const r of rows) {
      if (!can(channelPerms(this.sql, userId, r.id as string), P.view)) continue;
      const unread = this.sql
        .exec(
          "SELECT COUNT(*) AS n FROM (SELECT 1 FROM messages WHERE channel_id = ?1 AND id > ?2 LIMIT 100)",
          r.id,
          r.last_read,
        )
        .one().n as number;
      out.push({
        id: r.id as string,
        name: r.name as string,
        position: r.position as number,
        categoryId: (r.category_id as string | null) ?? null,
        type: r.type as ChannelType,
        topic: r.topic as string,
        isPrivate: !!r.private,
        epoch: r.epoch as number,
        lastReadId: r.last_read as number,
        unread,
        mentions: this.sql
          .exec(
            `SELECT COUNT(*) AS n FROM (
               SELECT DISTINCT t.message_id FROM mentions t JOIN messages m ON m.id = t.message_id
                WHERE t.channel_id = ?1 AND t.message_id > ?2
                  AND (t.user_id = ?3 OR t.user_id = '*'
                       OR t.user_id IN (SELECT '&' || role_id FROM member_roles WHERE user_id = ?3))
                  AND m.author != COALESCE((SELECT idx FROM authors WHERE user_id = ?3), -1) LIMIT 100)`,
            r.id,
            r.last_read,
            userId,
          )
          .one().n as number,
        slowMode: r.slow_mode as number,
        rotatePending: !!r.rotate_pending,
        allowPlain: !!r.allow_plain,
      });
    }
    return out;
  }

  createChannel(actor: string, input: NewChannel): { id: string; name: string; epoch: number } {
    this.member(actor);
    if (!can(serverPerms(this.sql, actor), P.manageChannels)) fail(403, "You don't have permission to do that.");
    if (
      input.categoryId &&
      !this.sql.exec("SELECT 1 FROM categories WHERE id = ?1", input.categoryId).toArray().length
    ) {
      fail(400, "Unknown category.");
    }
    const made = this.insertChannel(input, input.seals);
    this.audit.record(actor, "channel.create", null, { ch: made.id });
    return made;
  }

  private insertChannel(input: NewChannel, seals: SealInput[]): { id: string; name: string; epoch: number } {
    const name = input.name.trim();
    if (!name || name.length > GUILD_LIMITS.channelName) fail(400, "Invalid channel name.");
    if (!CHANNEL_TYPES.includes(input.type)) fail(400, "Unknown channel type.");
    if (input.topic.length > 200) fail(400, "The topic is too long.");
    const count = this.sql.exec("SELECT COUNT(*) AS n FROM channels").one().n as number;
    if (count >= GUILD_LIMITS.channels) fail(400, "This server has the maximum number of channels.");
    const id = input.id;
    if (!input.keyCheck) fail(400, "A key check is required.");
    if (this.sql.exec("SELECT 1 FROM channels WHERE id = ?1", id).toArray().length)
      fail(409, "That channel already exists.");
    this.sql.exec(
      `INSERT INTO channels (id, name, position, created_at, category_id, type, topic, private, epoch, rotated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?4)`,
      id,
      name,
      count,
      Date.now(),
      input.categoryId,
      input.type,
      input.topic,
      input.isPrivate ? 1 : 0,
    );
    if (input.isPrivate) {
      this.sql.exec(
        "INSERT INTO overrides (channel_id, kind, target, allow, deny) VALUES (?1, 'role', ?2, 0, ?3)",
        id,
        EVERYONE,
        P.view,
      );
    }
    this.insertSeals(id, 1, seals, true);
    setKeyCheck(this.sql, id, 1, input.keyCheck);
    this.broadcastAll({ type: "structure" });
    return { id, name, epoch: 1 };
  }

  editChannel(
    actor: string,
    channelId: string,
    patch: {
      name?: string;
      topic?: string;
      categoryId?: string | null;
      position?: number;
      slowMode?: number;
      allowPlain?: boolean;
    },
  ): void {
    this.assertChannel(channelId);
    if (!can(channelPerms(this.sql, actor, channelId), P.manageChannels)) fail(404, "Not found.");
    if (patch.name !== undefined) {
      const n = patch.name.trim();
      if (!n || n.length > GUILD_LIMITS.channelName) fail(400, "Invalid channel name.");
      this.sql.exec("UPDATE channels SET name = ?2 WHERE id = ?1", channelId, n);
    }
    if (patch.topic !== undefined) {
      if (patch.topic.length > 200) fail(400, "The topic is too long.");
      this.sql.exec("UPDATE channels SET topic = ?2 WHERE id = ?1", channelId, patch.topic);
    }
    if (patch.categoryId !== undefined) {
      if (
        patch.categoryId &&
        !this.sql.exec("SELECT 1 FROM categories WHERE id = ?1", patch.categoryId).toArray().length
      ) {
        fail(400, "Unknown category.");
      }
      this.sql.exec("UPDATE channels SET category_id = ?2 WHERE id = ?1", channelId, patch.categoryId);
    }
    if (patch.position !== undefined)
      this.sql.exec("UPDATE channels SET position = ?2 WHERE id = ?1", channelId, patch.position);
    if (patch.slowMode !== undefined) {
      if (!Number.isInteger(patch.slowMode) || patch.slowMode < 0 || patch.slowMode > GUILD_LIMITS.slowMax)
        fail(400, "Slow mode must be between 0 and 21600 seconds.");
      const was = this.sql.exec("SELECT slow_mode FROM channels WHERE id = ?1", channelId).one().slow_mode as number;
      this.sql.exec("UPDATE channels SET slow_mode = ?2 WHERE id = ?1", channelId, patch.slowMode);
      if (was !== patch.slowMode)
        this.audit.record(actor, "channel.slowmode", null, { ch: channelId, secs: patch.slowMode });
    }
    if (patch.allowPlain !== undefined) {
      const was = !!(this.sql.exec("SELECT allow_plain FROM channels WHERE id = ?1", channelId).one()
        .allow_plain as number);
      this.sql.exec("UPDATE channels SET allow_plain = ?2 WHERE id = ?1", channelId, patch.allowPlain ? 1 : 0);
      if (was !== patch.allowPlain)
        this.audit.record(actor, "channel.plain", null, { ch: channelId, on: patch.allowPlain ? 1 : 0 });
    }
    this.broadcastAll({ type: "structure" });
  }

  deleteChannel(actor: string, channelId: string): void {
    this.assertChannel(channelId);
    if (!can(channelPerms(this.sql, actor, channelId), P.manageChannels)) fail(404, "Not found.");
    if ((this.sql.exec("SELECT COUNT(*) AS n FROM channels").one().n as number) <= 1)
      fail(400, "A server needs at least one channel.");
    // Its reports go with it (evidence), so the log says who removed the channel.
    this.audit.record(actor, "channel.delete", null, { ch: channelId });
    this.sql.exec(
      "DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE channel_id = ?1)",
      channelId,
    );
    this.sql.exec("DELETE FROM mentions WHERE channel_id = ?1", channelId);
    this.sql.exec("DELETE FROM pins WHERE channel_id = ?1", channelId);
    this.sql.exec("DELETE FROM messages WHERE channel_id = ?1", channelId);
    this.sql.exec("DELETE FROM overrides WHERE channel_id = ?1", channelId);
    this.sql.exec("DELETE FROM channel_keys WHERE channel_id = ?1", channelId);
    this.sql.exec("DELETE FROM key_checks WHERE channel_id = ?1", channelId);
    this.sql.exec("DELETE FROM seal_rejects WHERE channel_id = ?1", channelId);
    this.sql.exec("DELETE FROM reports WHERE channel_id = ?1", channelId);
    this.sql.exec("DELETE FROM webhooks WHERE channel_id = ?1", channelId);
    this.sql.exec("DELETE FROM read_state WHERE channel_id = ?1", channelId);
    this.sql.exec("DELETE FROM channels WHERE id = ?1", channelId);
    this.broadcastAll({ type: "structure" });
  }

  createCategory(actor: string, name: string): { id: string } {
    this.member(actor);
    if (!can(serverPerms(this.sql, actor), P.manageChannels)) fail(403, "You don't have permission to do that.");
    const n = name.trim();
    if (!n || n.length > GUILD_LIMITS.channelName) fail(400, "Invalid category name.");
    const count = this.sql.exec("SELECT COUNT(*) AS n FROM categories").one().n as number;
    if (count >= 20) fail(400, "This server has the maximum number of categories.");
    const id = crypto.randomUUID();
    this.sql.exec("INSERT INTO categories (id, name, position) VALUES (?1, ?2, ?3)", id, n, count);
    this.broadcastAll({ type: "structure" });
    return { id };
  }

  // ---------- Roles and channel overrides ----------

  createRole(actor: string, input: { name: string; color: string | null; perms: number }): { id: string } {
    const ctx = this.active(actor);
    const count = this.sql.exec("SELECT COUNT(*) AS n FROM roles").one().n as number;
    if (count >= 50) fail(400, "This server has the maximum number of roles.");
    const name = input.name.trim();
    if (!name || name.length > 32) fail(400, "Invalid role name.");
    if (input.color !== null && !HEX_COLOR_RE.test(input.color)) fail(400, "Invalid colour.");
    const position = ctx.isOwner
      ? (this.sql.exec("SELECT COALESCE(MAX(position), 0) + 1 AS n FROM roles").one().n as number)
      : Math.max(1, Math.max(0, ...ctx.roles.map((r) => r.position)) - 1);
    if (!canEditRole(ctx, { id: "new", position: 0, perms: 0 }, input.perms & ALL) || (!ctx.isOwner && position < 1)) {
      fail(403, "You don't have permission to do that.");
    }
    const id = crypto.randomUUID();
    this.sql.exec(
      "INSERT INTO roles (id, name, color, position, perms) VALUES (?1, ?2, ?3, ?4, ?5)",
      id,
      name,
      input.color,
      position,
      input.perms & ALL,
    );
    this.audit.record(actor, "role.create", null, { role: id, perms: input.perms & ALL });
    this.broadcastAll({ type: "structure" });
    return { id };
  }

  editRole(
    actor: string,
    roleId: string,
    patch: { name?: string; color?: string | null; perms?: number },
  ): { rotationNeeded: boolean } {
    const ctx = this.active(actor);
    const target = role(this.sql, roleId);
    if (!target) fail(404, "Not found.");
    const perms = patch.perms === undefined ? target!.perms : patch.perms & ALL;
    const isEveryone = roleId === EVERYONE;
    if (!(isEveryone ? this.canManageEveryone(ctx, perms) : canEditRole(ctx, target!, perms))) {
      fail(403, "You don't have permission to do that.");
    }
    if (patch.name !== undefined && !isEveryone) {
      const n = patch.name.trim();
      if (!n || n.length > 32) fail(400, "Invalid role name.");
      this.sql.exec("UPDATE roles SET name = ?2 WHERE id = ?1", roleId, n);
    }
    if (patch.color !== undefined) {
      if (patch.color !== null && !HEX_COLOR_RE.test(patch.color)) fail(400, "Invalid colour.");
      this.sql.exec("UPDATE roles SET color = ?2 WHERE id = ?1", roleId, patch.color);
    }
    let rotationNeeded = false;
    if (patch.perms !== undefined) {
      const before = this.viewerMap();
      this.sql.exec("UPDATE roles SET perms = ?2 WHERE id = ?1", roleId, perms);
      rotationNeeded = this.flagLostView(before);
      if (perms !== target!.perms) this.audit.record(actor, "role.update", null, { role: roleId, perms });
    }
    this.broadcastAll({ type: "structure" });
    return { rotationNeeded };
  }

  deleteRole(actor: string, roleId: string): { rotationNeeded: boolean } {
    const ctx = this.active(actor);
    const target = role(this.sql, roleId);
    if (!target || roleId === EVERYONE) fail(404, "Not found.");
    if (!canEditRole(ctx, target!, 0)) fail(403, "You don't have permission to do that.");
    const before = this.viewerMap();
    this.sql.exec("DELETE FROM member_roles WHERE role_id = ?1", roleId);
    this.sql.exec("DELETE FROM overrides WHERE kind = 'role' AND target = ?1", roleId);
    this.sql.exec("DELETE FROM roles WHERE id = ?1", roleId);
    const rotationNeeded = this.flagLostView(before);
    this.audit.record(actor, "role.delete", null, { role: roleId });
    this.broadcastAll({ type: "structure" });
    return { rotationNeeded };
  }

  /** Gives or takes a role. Needs manageRoles, a role below your own, and a target who is below you. */
  assignRole(actor: string, targetUser: string, roleId: string, add: boolean): { rotationNeeded: boolean } {
    const ctx = this.active(actor);
    const target = role(this.sql, roleId);
    if (!target || roleId === EVERYONE || !isMember(this.sql, targetUser)) fail(404, "Not found.");
    if (!canEditRole(ctx, target!, target!.perms)) fail(403, "You don't have permission to do that.");
    if (targetUser !== actor && !outranks(ctx, memberContext(this.sql, targetUser)))
      fail(403, "You can't change someone with an equal or higher role.");
    const before = this.viewerMap();
    const changed = add
      ? this.sql.exec("INSERT OR IGNORE INTO member_roles (user_id, role_id) VALUES (?1, ?2)", targetUser, roleId)
          .rowsWritten
      : this.sql.exec("DELETE FROM member_roles WHERE user_id = ?1 AND role_id = ?2", targetUser, roleId).rowsWritten;
    if (changed > 0) this.audit.record(actor, "role.assign", targetUser, { role: roleId, add: add ? 1 : 0 });
    this.broadcastAll({ type: "structure" });
    return { rotationNeeded: this.flagLostView(before) };
  }

  /** Channel permission override for a role or a person. Returns whether anyone lost access (clients rotate). */
  setOverride(
    actor: string,
    channelId: string,
    o:
      | { kind: "role" | "user"; target: string; allow: number; deny: number }
      | { kind: "role" | "user"; target: string; clear: true },
  ): { rotationNeeded: boolean } {
    this.assertChannel(channelId);
    if (!can(channelPerms(this.sql, actor, channelId), P.manageChannels)) fail(404, "Not found.");
    if (o.kind === "role" ? !role(this.sql, o.target) : !isMember(this.sql, o.target)) fail(404, "Not found.");
    this.checkOverrideRank(actor, channelId, o);
    const before = this.viewerMap();
    if ("clear" in o) {
      this.sql.exec(
        "DELETE FROM overrides WHERE channel_id = ?1 AND kind = ?2 AND target = ?3",
        channelId,
        o.kind,
        o.target,
      );
    } else {
      const allow = o.allow & ALL;
      const deny = o.deny & ALL & ~allow;
      this.sql.exec(
        `INSERT INTO overrides (channel_id, kind, target, allow, deny) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(channel_id, kind, target) DO UPDATE SET allow = ?4, deny = ?5`,
        channelId,
        o.kind,
        o.target,
        allow,
        deny,
      );
    }
    this.audit.record(actor, "override.set", null, { ch: channelId, kind: o.kind, target: o.target });
    this.broadcastAll({ type: "structure" });
    return { rotationNeeded: this.flagLostView(before) };
  }

  /**
   * Managing a channel is not a way past the role hierarchy: unless the actor is the owner or an admin, they may
   * only touch the override of a role below their top role (or of @everyone) or of someone they outrank (or
   * themselves), and only for permissions they hold in this channel.
   */
  private checkOverrideRank(
    actor: string,
    channelId: string,
    o: { kind: "role" | "user"; target: string; allow?: number; deny?: number },
  ): void {
    const ctx = this.member(actor);
    if (ctx.isOwner || can(compute(ctx, []), P.admin)) return;
    const denied = () => fail(403, "You can't change permissions for someone or something above your rank.");
    if (o.kind === "role") {
      const target = role(this.sql, o.target);
      if (o.target !== EVERYONE && (!target || target.position >= Math.max(0, ...ctx.roles.map((r) => r.position)))) {
        denied();
      }
    } else if (o.target !== actor && !outranks(ctx, memberContext(this.sql, o.target))) denied();
    const mine = channelPerms(this.sql, actor, channelId);
    if ((((o.allow ?? 0) | (o.deny ?? 0)) & ALL & ~mine) !== 0)
      fail(403, "You can only change permissions you hold yourself.");
  }

  overrides(actor: string, channelId: string): ChannelOverrides {
    this.assertChannel(channelId);
    if (!can(channelPerms(this.sql, actor, channelId), P.manageChannels)) fail(404, "Not found.");
    return overridesFor(this.sql, channelId);
  }

  // ---------- Channel keys (end-to-end) ----------

  /** My sealed keys for this channel (every epoch I was given) and the current epoch. */
  getKeys(userId: string, channelId: string): { epoch: number; keys: SealRow[] } {
    this.viewChannel(userId, channelId);
    const epoch = this.sql.exec("SELECT epoch FROM channels WHERE id = ?1", channelId).one().epoch as number;
    const keys = this.sql
      .exec(
        `SELECT k.epoch, k.sealed, k.uploader, k.sig, c.check_value FROM channel_keys k
           LEFT JOIN key_checks c ON c.channel_id = k.channel_id AND c.epoch = k.epoch
          WHERE k.channel_id = ?1 AND k.recipient = ?2 ORDER BY k.epoch`,
        channelId,
        userId,
      )
      .toArray()
      .map((r) => ({
        epoch: r.epoch as number,
        sealed: r.sealed as string,
        uploader: r.uploader as string,
        sig: r.sig as string,
        keyCheck: (r.check_value as string | null) ?? null,
      }));
    return { epoch, keys };
  }

  /** Everyone who can see the channel (what a rotation has to seal for). */
  viewerIds(userId: string, channelId: string): string[] {
    this.viewChannel(userId, channelId);
    return viewers(this.sql, channelId);
  }

  /** People who can see the channel but hold no key for its current epoch yet (a member's client seals for them). */
  keyless(userId: string, channelId: string): string[] {
    this.viewChannel(userId, channelId);
    const epoch = this.sql.exec("SELECT epoch FROM channels WHERE id = ?1", channelId).one().epoch as number;
    const have = new Set(
      this.sql
        .exec("SELECT recipient FROM channel_keys WHERE channel_id = ?1 AND epoch = ?2", channelId, epoch)
        .toArray()
        .map((r) => r.recipient as string),
    );
    return viewers(this.sql, channelId).filter((u) => !have.has(u));
  }

  /** Insert-only: a member who holds the epoch key seals it for people who have none yet. */
  putSeals(uploader: string, channelId: string, epoch: number, seals: SealInput[], keyCheck?: string): number {
    this.viewChannel(uploader, channelId);
    const current = this.sql.exec("SELECT epoch FROM channels WHERE id = ?1", channelId).one().epoch as number;
    if (epoch !== current) fail(409, "That key epoch is not the current one.");
    // Epochs created with a key check only accept seals that carry the same check (a keyholder knows it).
    const stored = keyCheckOf(this.sql, channelId, epoch);
    if (stored !== null && keyCheck !== stored) fail(403, "That key does not match this channel's key check.");
    return this.insertSeals(channelId, epoch, seals, false);
  }

  /**
   * Starts a new epoch. Compare-and-set on the epoch number, and every current viewer must get a seal in the same
   * call, so nobody is left without a key and nobody removed gets one.
   */
  rotate(
    actor: string,
    channelId: string,
    expectedEpoch: number,
    seals: SealInput[],
    keyCheck?: string,
  ): { epoch: number } {
    const perms = this.viewChannel(actor, channelId);
    const row = this.sql.exec("SELECT epoch, rotated_at, rotate_pending FROM channels WHERE id = ?1", channelId).one();
    const manager = can(perms, P.manageChannels);
    // A rotation is only legitimate after someone lost access (flag) or when a channel manager asks for one.
    if (!row.rotate_pending && !manager) fail(403, "This channel's key doesn't need to change right now.");
    this.active(actor);
    if (row.epoch !== expectedEpoch) fail(409, "The channel key changed. Reload and try again.");
    // Every new epoch carries a key check (so recipients can tell a bad seal from a good one).
    if (!keyCheck) fail(400, "A key check is required.");
    // After someone lost access any member may rotate, but only one who already holds a seal for the epoch being
    // replaced and whose check is on record. The server cannot verify a key, so this keeps out members who never held
    // it (brand-new joiners, legacy epochs without a check): those wait for a channel manager.
    if (
      !manager &&
      (keyCheckOf(this.sql, channelId, expectedEpoch) === null ||
        !this.sql
          .exec(
            "SELECT 1 FROM channel_keys WHERE channel_id = ?1 AND epoch = ?2 AND recipient = ?3",
            channelId,
            expectedEpoch,
            actor,
          )
          .toArray().length)
    )
      fail(403, "Only a channel manager can change this key right now.");
    if (Date.now() - (row.rotated_at as number) < ROTATE_MIN_MS)
      fail(429, "This channel's key was changed a moment ago.");
    const need = new Set(viewers(this.sql, channelId));
    const got = new Set(seals.map((s) => s.recipient));
    if (need.size !== got.size || [...need].some((u) => !got.has(u)))
      fail(400, "Seal every current member exactly once.");
    const next = expectedEpoch + 1;
    this.insertSeals(channelId, next, seals, false);
    setKeyCheck(this.sql, channelId, next, keyCheck);
    this.sql.exec(
      "UPDATE channels SET epoch = ?2, rotated_at = ?3, rotate_pending = 0 WHERE id = ?1",
      channelId,
      next,
      Date.now(),
    );
    this.broadcastTo(channelId, { type: "rotated", channelId, epoch: next });
    return { epoch: next };
  }

  private insertSeals(channelId: string, epoch: number, seals: SealInput[], creating: boolean): number {
    if (seals.length > MAX_SEALS) fail(400, "Too many keys.");
    const allowed = new Set(creating ? viewers(this.sql, channelId) : viewers(this.sql, channelId));
    let inserted = 0;
    for (const s of seals) {
      if (!allowed.has(s.recipient)) fail(400, "A key was sealed for someone who cannot see this channel.");
      // A recipient who proved this uploader's seal bad does not get another from them.
      if (rejectedUploader(this.sql, channelId, epoch, s.recipient, s.uploader)) continue;
      const r = this.sql.exec(
        "INSERT OR IGNORE INTO channel_keys (channel_id, epoch, recipient, sealed, uploader, sig) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        channelId,
        epoch,
        s.recipient,
        s.sealed,
        s.uploader,
        s.sig,
      );
      inserted += r.rowsWritten > 0 ? 1 : 0;
    }
    if (creating && !seals.length) fail(400, "A new channel needs its first key.");
    return inserted;
  }

  // ---------- Messages ----------

  async send(
    userId: string,
    channelId: string,
    msg: {
      body: string;
      epoch: number;
      clientId: string;
      replyTo: number | null;
      mentions?: MessageMentions;
      /** Seconds until the server deletes the message (disappearing messages). */
      ttl?: number;
    },
  ): Promise<GuildMessage> {
    const perms = this.viewChannel(userId, channelId);
    if (!can(perms, P.send)) fail(403, "You can't send messages in this channel.");
    // A retry of a send that already went through (an outbox replay, a lost response) returns the stored message:
    // one row, no second broadcast. Parallel duplicates share one promise (the budget check below yields).
    // Checked before slow mode, so a retry of a delivered message is not answered with 429.
    const dupKey = `${channelId}:${userId}:${msg.clientId}`;
    const running = this.sending.get(dupKey);
    if (running) return running;
    const stored = this.findSent(userId, channelId, msg.clientId);
    if (stored) return stored;
    const slow = this.sql.exec("SELECT slow_mode FROM channels WHERE id = ?1", channelId).one().slow_mode as number;
    if (slow > 0 && !can(perms, P.manageMessages) && !can(perms, P.manageChannels)) {
      const last = this.lastSentAt(userId, channelId);
      const wait = Math.ceil((last + slow * 1000 - Date.now()) / 1000);
      if (wait > 0) fail(429, `Slow mode is on. Wait ${wait}s before sending again.`);
    }
    const first = this.sendNew(userId, channelId, perms, slow, msg);
    this.sending.set(dupKey, first);
    try {
      return await first;
    } finally {
      this.sending.delete(dupKey);
    }
  }

  private push!: GuildPush;

  /** The person's mirrored push preferences for this server (or the defaults). */
  getPushPrefs(userId: string): PushPrefs & { saved: boolean } {
    if (!isMember(this.sql, userId)) fail(404, "Not found.");
    const p = getPrefs(this.sql, userId);
    return { ...(p ?? DEFAULT_PUSH_PREFS), saved: !!p };
  }

  setPushPrefs(userId: string, raw: unknown): PushPrefs {
    if (!isMember(this.sql, userId)) fail(404, "Not found.");
    const p = savePrefs(this.sql, userId, raw);
    if (!p) fail(400, "Invalid notification settings.");
    return p;
  }

  private readonly sending = new Map<string, Promise<GuildMessage>>();

  /** The caller's own recent message with this clientId (last 50 of the channel: a retry comes right after). */
  private findSent(userId: string, channelId: string, clientId: string): GuildMessage | null {
    const rows = this.sql
      .exec(
        `SELECT m.*, a.user_id AS author_id, r.data AS reactions
           FROM (SELECT * FROM messages WHERE channel_id = ?1 ORDER BY id DESC LIMIT 50) m
           JOIN authors a ON a.idx = m.author LEFT JOIN reactions r ON r.message_id = m.id
          WHERE m.client_id = ?2 AND a.user_id = ?3 LIMIT 1`,
        channelId,
        clientId,
        userId,
      )
      .toArray();
    return rows.length ? this.withMentions(channelId, rows)[0] : null;
  }

  private async sendNew(
    userId: string,
    channelId: string,
    perms: number,
    slow: number,
    msg: {
      body: string;
      epoch: number;
      clientId: string;
      replyTo: number | null;
      mentions?: MessageMentions;
      /** Seconds until the server deletes the message (disappearing messages). */
      ttl?: number;
    },
  ): Promise<GuildMessage> {
    const mentions = this.checkMentions(userId, channelId, perms, msg.mentions);
    // Server-enforced automod (metadata only): send rate and how many people one message names.
    automodGate(
      this.modHost(),
      this.automodState,
      userId,
      channelId,
      perms,
      mentions.users.length + mentions.roles.length + (mentions.everyone ? 1 : 0),
    );
    // Claim the slow-mode slot now, before the first await: the budget check yields, and parallel sends from one
    // person would otherwise all pass the check above. Given back if this send fails.
    const claim = slow > 0 ? this.claimSlot(userId, channelId) : null;
    try {
      return await this.deliver(userId, channelId, msg, mentions);
    } catch (e) {
      if (claim) this.releaseSlot(claim);
      throw e;
    }
  }

  private async deliver(
    userId: string,
    channelId: string,
    msg: { body: string; epoch: number; clientId: string; replyTo: number | null; ttl?: number },
    mentions: MessageMentions,
  ): Promise<GuildMessage> {
    const { body, epoch, clientId, replyTo } = msg;
    if ((await this.overBudget()).messages) fail(429, "Relay has reached today's message limit. Try again tomorrow.");
    this.take(userId);
    if (!E2E_RE.test(body)) fail(400, "Messages must be encrypted.");
    const current = this.sql.exec("SELECT epoch FROM channels WHERE id = ?1", channelId).one().epoch as number;
    if (epoch !== current) fail(409, "The channel key changed. Reload and try again.");
    if (replyTo !== null && !this.messageRow(channelId, replyTo)) fail(400, "Reply target not found.");
    const now = Date.now();
    const id = this.sql
      .exec(
        "INSERT INTO messages (channel_id, author, body, reply_to, created_at, epoch, client_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) RETURNING id",
        channelId,
        this.authorIdx(userId),
        body,
        replyTo,
        now,
        epoch,
        clientId,
      )
      .one().id as number;
    if (msg.ttl) {
      const at = now + msg.ttl * 1000;
      this.sql.exec("INSERT INTO expiry (message_id, channel_id, at) VALUES (?1, ?2, ?3)", id, channelId, at);
      this.ctx.waitUntil(this.armSweep(at));
    }
    // One row per named person, one '*' row for @everyone, one '&roleId' row per role. Never one per member.
    const keys = [...mentions.users, ...(mentions.everyone ? ["*"] : []), ...mentions.roles.map((r) => "&" + r)];
    for (const k of keys)
      this.sql.exec("INSERT INTO mentions (channel_id, message_id, user_id) VALUES (?1, ?2, ?3)", channelId, id, k);
    const message: GuildMessage = {
      id,
      channelId,
      authorId: userId,
      body,
      replyTo,
      createdAt: now,
      editedAt: null,
      reactions: {},
      epoch,
      clientId,
      mentions,
    };
    // Mention rows are writes too: weigh them in the daily meter so pings cannot burn the free row budget.
    this.countMessage(1 + Math.ceil(keys.length / 2));
    this.broadcastTo(channelId, { type: "message", message });
    this.ctx.waitUntil(this.push.dispatch(userId, channelId, mentions));
    return message;
  }

  list(
    userId: string,
    channelId: string,
    before: number | null,
    limit: number,
    after: number | null = null,
  ): GuildMessage[] {
    this.viewChannel(userId, channelId);
    const n = Math.min(Math.max(1, limit), GUILD_LIMITS.page);
    if (after !== null) {
      // Catch-up after a cursor: the oldest messages newer than `after`, oldest first.
      const newer = this.sql
        .exec(
          `SELECT m.*, a.user_id AS author_id, r.data AS reactions FROM messages m
             JOIN authors a ON a.idx = m.author LEFT JOIN reactions r ON r.message_id = m.id
            WHERE m.channel_id = ?1 AND m.id > ?2 ORDER BY m.id ASC LIMIT ?3`,
          channelId,
          after,
          n,
        )
        .toArray();
      return this.withMentions(channelId, newer);
    }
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
    return this.withMentions(channelId, rows);
  }

  private withMentions(channelId: string, rows: Row[]): GuildMessage[] {
    const by = new Map<number, MessageMentions>();
    if (rows.length) {
      const ids = rows.map((r) => r.id as number);
      for (const t of this.sql
        .exec(
          "SELECT message_id, user_id FROM mentions WHERE channel_id = ?1 AND message_id BETWEEN ?2 AND ?3",
          channelId,
          Math.min(...ids),
          Math.max(...ids),
        )
        .toArray()) {
        const m = by.get(t.message_id as number) ?? { users: [], roles: [], everyone: false };
        const k = t.user_id as string;
        if (k === "*") m.everyone = true;
        else if (k.startsWith("&")) m.roles.push(k.slice(1));
        else m.users.push(k);
        by.set(t.message_id as number, m);
      }
    }
    return rows.map((r) => toMessage(r, by.get(r.id as number)));
  }

  /**
   * Validates mention metadata. Duplicates and unknown or non-viewing people are 400 (not silently dropped, so it is
   * no oracle for who sees a private channel); @everyone and roles need mentionAll. The channel overrides are read
   * once and member contexts memoised, so a send never repeats that work per mention.
   */
  private checkMentions(userId: string, channelId: string, perms: number, m?: MessageMentions): MessageMentions {
    const out: MessageMentions = { users: [], roles: [], everyone: false };
    if (!m) return out;
    if (new Set(m.users).size !== m.users.length || new Set(m.roles).size !== m.roles.length)
      fail(400, "Duplicate mention.");
    if (m.users.length > GUILD_LIMITS.mentionUsers || m.roles.length > GUILD_LIMITS.mentionRoles)
      fail(400, "Too many mentions.");
    if ((m.everyone || m.roles.length) && !can(perms, P.mentionAll))
      fail(403, "You don't have permission to mention everyone or roles.");
    const ov = m.users.length ? overridesFor(this.sql, channelId) : [];
    for (const u of m.users) {
      if (!isMember(this.sql, u) || !can(compute(memberContext(this.sql, u), ov), P.view))
        fail(400, "Unknown mention.");
    }
    for (const r of m.roles) if (r === EVERYONE || !role(this.sql, r)) fail(400, "Unknown mention.");
    out.users = m.users.filter((u) => u !== userId);
    out.roles = m.roles;
    out.everyone = !!m.everyone;
    return out;
  }

  private lastSentAt(userId: string, channelId: string): number {
    const mem = this.lastSend.get(`${channelId}:${userId}`);
    if (mem !== undefined) return mem;
    const row = this.sql
      .exec(
        `SELECT created_at FROM (SELECT author, created_at FROM messages WHERE channel_id = ?1 ORDER BY id DESC LIMIT 500)
          WHERE author = (SELECT idx FROM authors WHERE user_id = ?2) ORDER BY created_at DESC LIMIT 1`,
        channelId,
        userId,
      )
      .toArray()[0];
    return (row?.created_at as number | undefined) ?? 0;
  }

  private claimSlot(userId: string, channelId: string): { key: string; prev: number | undefined } {
    const now = Date.now();
    if (this.lastSend.size > 5000) {
      for (const [k, at] of this.lastSend) if (now - at > GUILD_LIMITS.slowMax * 1000) this.lastSend.delete(k);
    }
    const key = `${channelId}:${userId}`;
    const prev = this.lastSend.get(key);
    this.lastSend.set(key, now);
    return { key, prev };
  }

  private releaseSlot(c: { key: string; prev: number | undefined }): void {
    if (c.prev === undefined) this.lastSend.delete(c.key);
    else this.lastSend.set(c.key, c.prev);
  }

  // ---------- Webhooks and bots (Phase 8h/8i): thin delegates, the logic lives in guild-bots.ts ----------

  /** The structure's `bots` field: public names and commands, only when there are any. */
  private botsOf(): { bots?: ReturnType<typeof botsForStructure> } {
    const bots = botsForStructure(this.sql);
    return bots.length ? { bots } : {};
  }

  listWebhooks(actor: string) {
    return listWebhooks(this.botsHost(), actor);
  }
  createWebhook(
    actor: string,
    p: { id: string; channelId: string; name: string; avatarColor?: string | null; tokenHash: string },
  ) {
    return createWebhook(this.botsHost(), actor, p);
  }
  rotateWebhook(actor: string, id: string, tokenHash: string) {
    return rotateWebhook(this.botsHost(), actor, id, tokenHash);
  }
  deleteWebhook(actor: string, id: string) {
    deleteWebhook(this.botsHost(), this.botState, actor, id);
    return { ok: true };
  }
  hookPost(id: string, hash: string, body: { content: string; username?: string }) {
    return hookPost(this.botsHost(), this.botState, id, hash, body);
  }
  listBots(actor: string) {
    return listBots(this.botsHost(), actor);
  }
  createBot(
    actor: string,
    p: { id: string; name: string; avatarColor?: string | null; scopes: string[]; tokenHash: string },
  ) {
    return createBot(this.botsHost(), actor, p);
  }
  rotateBot(actor: string, id: string, tokenHash: string) {
    return rotateBot(this.botsHost(), actor, id, tokenHash);
  }
  deleteBot(actor: string, id: string) {
    deleteBot(this.botsHost(), this.botState, actor, id);
    return { ok: true };
  }
  botCommands(id: string, hash: string, commands: unknown) {
    return putCommands(this.botsHost(), id, hash, commands);
  }
  botMessage(id: string, hash: string, body: { channelId: string; content: string }) {
    return botMessage(this.botsHost(), this.botState, id, hash, body);
  }
  botRespond(id: string, hash: string, interactionId: string, body: { content: string; ephemeral?: boolean }) {
    return botRespond(this.botsHost(), this.botState, id, hash, interactionId, body);
  }

  private botsHost(): BotsHost {
    return (this.botsHostCache ??= {
      sql: this.sql,
      audit: this.audit,
      authorize: (a, n) => this.check(a, n),
      broadcastAll: (e) => this.broadcastAll(e),
      sendTo: (u, e) => this.sendTo(u, e),
      botSockets: (id) => this.ctx.getWebSockets("bot:" + id),
      closeBotSockets: (id, why) => {
        for (const ws of this.ctx.getWebSockets("bot:" + id)) {
          try {
            ws.close(1008, why);
          } catch {
            /* already closing */
          }
        }
      },
      botsOn: async () => !(await this.overBudget()).botsOff,
      assertPlainAllowed: async () => {
        const b = await this.overBudget();
        if (b.botsOff) fail(503, "Webhooks and bots are turned off for this app.", "bots_off");
        if (b.plain) fail(429, "Relay has reached today's limit for webhook and bot posts.", "rate_day");
      },
      postPlain: (author, channelId, name, content) => this.deliverPlain(author, channelId, name, content),
    });
  }

  /**
   * One plaintext-marked message (epoch 0) from a webhook or bot. The body is plain text with mentions already
   * defanged; no mention rows are written, so nobody is pinged. Counts in the message meter and the plaintext meter.
   */
  private async deliverPlain(author: string, channelId: string, name: string, content: string): Promise<GuildMessage> {
    if ((await this.overBudget()).messages) fail(429, "Relay has reached today's message limit. Try again tomorrow.");
    const now = Date.now();
    const clientId = `n:${name}`;
    const id = this.sql
      .exec(
        "INSERT INTO messages (channel_id, author, body, reply_to, created_at, epoch, client_id) VALUES (?1, ?2, ?3, NULL, ?4, 0, ?5) RETURNING id",
        channelId,
        this.authorIdx(author),
        content,
        now,
        clientId,
      )
      .one().id as number;
    const message: GuildMessage = {
      id,
      channelId,
      authorId: author,
      body: content,
      replyTo: null,
      createdAt: now,
      editedAt: null,
      reactions: {},
      epoch: 0,
      clientId,
      mentions: { users: [], roles: [], everyone: false },
      plain: true,
      authorName: name,
    };
    this.countMessage(1);
    this.pendingPlain++;
    // Plaintext posts are capped app-wide in D1, so each one is added to the meter right away (at most the daily cap
    // of writes): an object that sleeps between posts still counts them.
    this.ctx.waitUntil(this.flushUsage());
    this.broadcastTo(channelId, { type: "message", message });
    return message;
  }

  // ---------- Pins ----------

  /** Needs manageMessages in the channel. Idempotent; at most 50 per channel. One row written. */
  pinMessage(userId: string, channelId: string, id: number): void {
    const perms = this.viewChannel(userId, channelId);
    if (!can(perms, P.manageMessages)) fail(403, "You don't have permission to pin messages.");
    this.take(userId);
    if (!this.messageRow(channelId, id)) fail(404, "Not found.");
    if (this.sql.exec("SELECT 1 FROM pins WHERE channel_id = ?1 AND message_id = ?2", channelId, id).toArray().length)
      return;
    const n = this.sql.exec("SELECT COUNT(*) AS n FROM pins WHERE channel_id = ?1", channelId).one().n as number;
    if (n >= GUILD_LIMITS.pins) fail(400, "This channel has the maximum number of pinned messages.");
    this.sql.exec(
      "INSERT INTO pins (channel_id, message_id, pinned_by, at) VALUES (?1, ?2, ?3, ?4)",
      channelId,
      id,
      userId,
      Date.now(),
    );
    this.audit.record(userId, "message.pin", null, { ch: channelId, mid: id });
    this.broadcastTo(channelId, { type: "pins", channelId, messageId: id, pinned: true });
  }

  unpinMessage(userId: string, channelId: string, id: number): void {
    const perms = this.viewChannel(userId, channelId);
    if (!can(perms, P.manageMessages)) fail(403, "You don't have permission to unpin messages.");
    this.take(userId);
    const r = this.sql.exec("DELETE FROM pins WHERE channel_id = ?1 AND message_id = ?2", channelId, id);
    if (r.rowsWritten > 0) {
      this.audit.record(userId, "message.unpin", null, { ch: channelId, mid: id });
      this.broadcastTo(channelId, { type: "pins", channelId, messageId: id, pinned: false });
    }
  }

  /** Newest pin first, at most 50. */
  listPins(userId: string, channelId: string): GuildMessage[] {
    this.viewChannel(userId, channelId);
    const rows = this.sql
      .exec(
        `SELECT m.*, a.user_id AS author_id, r.data AS reactions FROM pins p
           JOIN messages m ON m.id = p.message_id JOIN authors a ON a.idx = m.author
           LEFT JOIN reactions r ON r.message_id = m.id
          WHERE p.channel_id = ?1 ORDER BY p.at DESC, p.message_id DESC LIMIT 50`,
        channelId,
      )
      .toArray();
    return this.withMentions(channelId, rows);
  }

  /** Re-encrypted under the channel's current epoch with a fresh nonce; the author only. */
  edit(userId: string, channelId: string, id: number, edit: { body: string; epoch: number }): GuildMessage {
    // Editing is sending: without `send` (revoked, or timed out) old messages are frozen too.
    if (!can(this.viewChannel(userId, channelId), P.send)) fail(403, "You can't edit messages in this channel.");
    this.take(userId);
    const row = this.ownMessage(userId, channelId, id);
    if (!E2E_RE.test(edit.body)) fail(400, "Messages must be encrypted.");
    const current = this.sql.exec("SELECT epoch FROM channels WHERE id = ?1", channelId).one().epoch as number;
    if (edit.epoch !== current) fail(409, "The channel key changed. Reload and try again.");
    const now = Date.now();
    this.sql.exec(
      "UPDATE messages SET body = ?1, edited_at = ?2, epoch = ?3 WHERE id = ?4",
      edit.body,
      now,
      edit.epoch,
      id,
    );
    const [message] = this.withMentions(channelId, [
      {
        ...row,
        body: edit.body,
        edited_at: now,
        epoch: edit.epoch,
        reactions: this.sql.exec("SELECT data FROM reactions WHERE message_id = ?1", id).toArray()[0]?.data ?? null,
      },
    ]);
    this.broadcastTo(channelId, { type: "edit", message });
    return message;
  }

  /** The author, or anyone who can manage messages in the channel. */
  remove(userId: string, channelId: string, id: number, reason?: string): void {
    const perms = this.viewChannel(userId, channelId);
    this.take(userId);
    const row = this.messageRow(channelId, id);
    if (!row) fail(404, "Not found.");
    if (row!.author_id !== userId && !can(perms, P.manageMessages)) fail(403, "You can only delete your own messages.");
    this.dropMessage(channelId, id);
    noteModDelete(this.modHost(), userId, row!.author_id as string, channelId, id, reason);
  }

  /** Removes one message and everything hanging off it, and tells the channel. */
  private dropMessage(channelId: string, id: number): void {
    this.sql.exec("DELETE FROM messages WHERE id = ?1", id);
    this.sql.exec("DELETE FROM reactions WHERE message_id = ?1", id);
    this.sql.exec("DELETE FROM expiry WHERE message_id = ?1", id);
    this.sql.exec("DELETE FROM mentions WHERE channel_id = ?1 AND message_id = ?2", channelId, id);
    if (this.sql.exec("DELETE FROM pins WHERE channel_id = ?1 AND message_id = ?2", channelId, id).rowsWritten > 0)
      this.broadcastTo(channelId, { type: "pins", channelId, messageId: id, pinned: false });
    this.broadcastTo(channelId, { type: "delete", channelId, id });
  }

  /** Disappearing messages whose time has come (at most 200 per alarm; the next alarm picks up the rest). */
  private expireMessages(now: number): void {
    const due = this.sql.exec("SELECT message_id, channel_id FROM expiry WHERE at <= ?1 LIMIT 200", now).toArray();
    for (const d of due) this.dropMessage(d.channel_id as string, d.message_id as number);
    for (const d of due) this.sql.exec("DELETE FROM expiry WHERE message_id = ?1", d.message_id);
  }

  private expiryDeadline(): number | null {
    return this.sql.exec("SELECT MIN(at) AS t FROM expiry").one().t as number | null;
  }

  // ---------- Moderation (Phase 8): thin delegates, the logic lives in guild-mod.ts ----------

  /** One page of the audit log. Needs viewAudit. */
  auditPage(
    actor: string,
    q: { before?: number | null; limit?: number; actor?: string | null; action?: string | null },
  ) {
    this.check(actor, "viewAudit");
    return this.audit.page(q);
  }

  timeoutMember(actor: string, target: string, minutes: number, reason?: string) {
    return timeoutMember(this.modHost(), actor, target, minutes, reason);
  }

  liftTimeout(actor: string, target: string) {
    return liftTimeout(this.modHost(), actor, target);
  }

  checkKick(actor: string, target: string): void {
    checkKick(this.modHost(), actor, target);
  }

  kickMember(actor: string, target: string, reason?: string) {
    return kickMember(this.modHost(), actor, target, reason);
  }

  checkBan(actor: string, target: string): void {
    checkBan(this.modHost(), actor, target);
  }

  banMember(actor: string, target: string, reason: string | undefined, purgeHours: number, repeat = false) {
    return banMember(this.modHost(), actor, target, reason, purgeHours, repeat);
  }

  recordUnban(actor: string, target: string): void {
    recordUnban(this.modHost(), actor, target);
  }

  bulkDelete(actor: string, channelId: string, ids: number[], reason?: string) {
    return bulkDelete(this.modHost(), actor, channelId, ids, reason);
  }

  report(userId: string, channelId: string, messageId: number, input: { reason: ReportReason; note?: string }) {
    return createReport(this.modHost(), userId, channelId, messageId, input);
  }

  reports(actor: string, status: ReportStatus | "all", before: number | null, limit: number) {
    return listReports(this.modHost(), actor, status, before, limit);
  }

  handleReport(actor: string, id: number, status: ReportStatus, action?: ReportAction) {
    return handleReport(this.modHost(), actor, id, status, action);
  }

  /** Needs manageServer. Rules are validated and size-capped (shared/automod.ts); members' clients read them from the structure. */
  setAutomod(actor: string, raw: unknown) {
    return setAutomod(this.modHost(), this.automodState, actor, raw);
  }

  /** Needs manageServer: default notification level and audit retention. */
  setServerSettings(
    actor: string,
    patch: { defaultNotifyLevel?: "all" | "mentions" | "nothing"; auditRetentionDays?: number },
  ) {
    return setServerSettings(this.modHost(), actor, patch);
  }

  /** The Worker changed invites in D1 after its own checks; this records the audit row. */
  recordInvite(actor: string, action: AuditAction, target: string | null, meta: Record<string, string | number>) {
    recordInvite(this.modHost(), actor, action, target, meta);
  }

  /** A recipient's key check failed on the seal they were given: drop it and ask for a new one. */
  rejectSeal(userId: string, channelId: string, epoch: number, uploader: string): void {
    rejectSeal(this.modHost(), userId, channelId, epoch, uploader);
  }

  /** Toggles the user's reaction. All of a message's reactions live in one JSON row. */
  react(userId: string, channelId: string, id: number, emoji: string): Record<string, string[]> {
    if (!can(this.viewChannel(userId, channelId), P.react)) fail(403, "You can't react in this channel.");
    this.take(userId);
    if (!this.messageRow(channelId, id)) fail(404, "Not found.");
    const row = this.sql.exec("SELECT data FROM reactions WHERE message_id = ?1", id).toArray()[0];
    // Null prototype: an emoji key like "constructor" or "__proto__" must be an ordinary key, never an inherited member.
    const data: Record<string, string[]> = Object.assign(
      Object.create(null),
      row ? JSON.parse(row.data as string) : {},
    );
    const users = new Set(Object.hasOwn(data, emoji) ? data[emoji] : []);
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
    const out = { ...data };
    this.broadcastTo(channelId, { type: "reactions", channelId, id, reactions: out });
    return out;
  }

  /** Never moves backwards, and writes nothing when nothing changed. */
  markRead(userId: string, channelId: string, messageId: number): number {
    this.viewChannel(userId, channelId);
    // A message id that is not in this channel (another channel's, or made up) must not move the read marker.
    const top = this.sql.exec("SELECT COALESCE(MAX(id), 0) AS n FROM messages WHERE channel_id = ?1", channelId).one()
      .n as number;
    messageId = Math.min(messageId, top);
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
        "SELECT COALESCE(SUM(MAX(bytes, reserved)), 0) AS n FROM uploads WHERE user_id = ?1 AND created_at > ?2",
        userId,
        now - DAY_MS,
      )
      .one().n as number;
    if (day + size > MEDIA_LIMITS.userDayBytes) fail(429, "You've reached today's upload limit.");
    const total = this.sql.exec("SELECT COALESCE(SUM(bytes), 0) AS n FROM uploads WHERE deleted = 0").one().n as number;
    if (total + size > MEDIA_LIMITS.guildBytes) fail(400, "This server is out of media space.");
    const id = crypto.randomUUID();
    this.sql.exec(
      "INSERT INTO uploads (id, user_id, bytes, chunks, created_at, done, reserved) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?3)",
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
    this.expireMessages(now);
    await this.voice.tick();
    await this.schedule();
  }

  /** The earliest upload deadline (orphan sweep, tombstone purge), or null. */
  private uploadDeadline(): number | null {
    const next = this.sql
      .exec(
        "SELECT MIN(CASE WHEN deleted = 1 THEN created_at + ?1 ELSE created_at + ?2 END) AS t FROM uploads WHERE (deleted = 1) OR (done = 0)",
        DAY_MS,
        ORPHAN_MS,
      )
      .one().t as number | null;
    return next;
  }

  /** One scheduler for uploads and voice: the alarm is always the earlier of the two deadlines (none: hibernate). */
  private async schedule(): Promise<void> {
    const times = [this.uploadDeadline(), this.voice.nextDeadline(), this.expiryDeadline()].filter(
      (t): t is number => t !== null,
    );
    if (times.length) await this.ctx.storage.setAlarm(Math.max(Math.min(...times), Date.now()) + 1000);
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
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || cur > at + 1000) await this.ctx.storage.setAlarm(at + 1000);
  }

  // ---------- Voice (bookkeeping only; media goes client to SFU) ----------

  /** Seat in a voice channel. The Worker created the SFU session first. */
  async voiceJoin(userId: string, channelId: string, sessionId: string) {
    const r = this.voice.join(userId, channelId, sessionId);
    this.ctx.waitUntil(this.armSweep(Date.now() + 5 * 60_000));
    return { ...r, egress: await this.voice.egress() };
  }

  voiceLeave(userId: string): { left: boolean } {
    return { left: this.voice.leave(userId) !== null };
  }

  voiceModerate(actor: string, target: string, patch: { srvMuted?: boolean; srvDeafened?: boolean; moveTo?: string }) {
    return this.voice.moderate(actor, target, patch);
  }

  async voiceState(userId: string) {
    const state = this.voice.state(userId);
    return { ...state, egress: await this.voice.egress() };
  }

  /** Before the SFU call: validates and reserves pulls, checks declared local tracks. */
  async voiceCheckPull(
    userId: string,
    channelId: string,
    sessionId: string,
    pulls: { sessionId: string; trackName: string }[],
    local: string[],
  ): Promise<{ ok: true }> {
    const r = await this.voice.checkPull(userId, channelId, sessionId, pulls, local);
    // A video pull makes the alarm tick every 60 s (the SFU may be sending 2.75 MB/s per 4K viewer).
    if (r.video) this.ctx.waitUntil(this.armSweep(Date.now() + VIDEO_TICK_MS));
    return { ok: true };
  }

  /** After the SFU answered a pull: remember mids, drop refused tracks. */
  voiceBindPulls(
    userId: string,
    sessionId: string,
    bound: { sessionId: string; trackName: string; mid: string }[],
    failed: { sessionId: string; trackName: string }[],
  ): { ok: true } {
    this.voice.bindPulls(userId, sessionId, bound, failed);
    return { ok: true };
  }

  /** After the SFU closed tracks the viewer asked to close: stop charging them. */
  voiceClosePulls(userId: string, sessionId: string, mids: string[]): { closed: number } {
    return { closed: this.voice.closePulls(userId, sessionId, mids) };
  }

  // ---------- Your data: export, leave, delete ----------

  /** Everything this person wrote here (ciphertext) plus their read state. Scans at most 20,000 rows. */
  exportFor(userId: string): { messages: Omit<GuildMessage, "reactions" | "mentions">[] } {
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
        epoch: r.epoch as number,
        clientId: r.client_id as string,
      })),
    };
  }

  /**
   * The person is gone: their messages stay (the conversation must still read) but point at "deleted:N", with one
   * write. Their reactions, read state and uploads are removed.
   */
  async anonymize(guildId: string, userId: string, nextOwner: string | null): Promise<void> {
    this.voice.leave(userId, "removed");
    this.closeSockets(userId);
    if (nextOwner && metaGet(this.sql, "owner") === userId) {
      this.sql.exec("UPDATE meta SET v = ?1 WHERE k = 'owner'", nextOwner);
    }
    this.sql.exec("DELETE FROM members WHERE user_id = ?1", userId);
    this.sql.exec("DELETE FROM member_roles WHERE user_id = ?1", userId);
    this.sql.exec("UPDATE authors SET user_id = 'deleted:' || idx WHERE user_id = ?1", userId);
    this.sql.exec("DELETE FROM read_state WHERE user_id = ?1", userId);
    this.sql.exec("DELETE FROM mentions WHERE user_id = ?1", userId);
    dropPrefs(this.sql, userId);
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
    if (new URL(request.url).pathname === "/api/bots/gateway") return this.botGateway(request);
    const userId = request.headers.get("X-User-Id");
    if (!userId || !isMember(this.sql, userId)) return new Response("Not found", { status: 404 });
    // Every broadcast fans out to every socket: cap what one person can hold open here.
    let open = 0;
    for (const s of this.ctx.getWebSockets()) {
      if ((s.deserializeAttachment() as Attachment | null)?.userId === userId) open++;
    }
    if (open >= MAX_SOCKETS_PER_USER) return new Response("Too many connections", { status: 429 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const sid = crypto.randomUUID();
    server.serializeAttachment({
      userId,
      sid,
      name: (request.headers.get("X-Username") ?? "").slice(0, 40),
    } satisfies Attachment);
    this.voice.onSocketOpen(userId, sid);
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * A bot's gateway socket (Phase 8i). The Worker verified the token's tag and passed SHA-256 of the secret; the stored
   * hash decides here. Hibernating like every socket here, one per bot (a newer connection replaces the older), and it
   * only ever receives `interaction` frames (see botsHost.botSockets users and `broadcast`, which skips these sockets).
   */
  private botGateway(request: Request): Response {
    const id = request.headers.get("X-Bot-Id") ?? "";
    try {
      authBot(this.sql, id, request.headers.get("X-Bot-Hash") ?? "", "commands");
    } catch (e) {
      const scope = e instanceof Error && e.message.startsWith("[403");
      return new Response(scope ? "Missing scope" : "Unauthorized", { status: scope ? 403 : 401 });
    }
    for (const old of this.ctx.getWebSockets("bot:" + id)) {
      try {
        old.close(1000, "Replaced by a newer connection");
      } catch {
        /* already closing */
      }
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, ["bot:" + id]);
    server.serializeAttachment({ botId: id });
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Only typing, voice flags and slash commands are accepted from clients (never stored); messages go through HTTP. */
  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void | Promise<void> {
    const att = ws.deserializeAttachment() as { userId?: string; botId?: string; name?: string } | null;
    if (att?.botId) {
      // Bots send nothing but the "ping" the auto-response already answered without waking this object.
      ws.close(1008, "Bots send no frames");
      return;
    }
    const me = att?.userId;
    // A burst cap per socket (the DO is billed per message): a flood closes the socket, the client reconnects with backoff.
    if (me && this.frameFlood(ws)) {
      ws.close(1008, "Too many messages");
      return;
    }
    // 200 characters for everything, except voice-media and interact, which have their own caps.
    if (!me || typeof raw !== "string" || raw.length > BOT_LIMITS.interactFrame) return;
    let data: { type?: unknown; channelId?: unknown; muted?: unknown; deafened?: unknown };
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (data === null || typeof data !== "object") return;
    if (data.type === "interact") return interact(this.botsHost(), this.botState, me, att?.name ?? "", data);
    if (raw.length > VOICE_MEDIA_FRAME_MAX) return;
    if (data.type === "voice-media") return this.voice.onMedia(ws, data as Record<string, unknown>);
    if (raw.length > 200) return;
    if (data.type === "voice-self") return this.voice.onSelf(ws, data);
    if (data.type !== "typing" || typeof data.channelId !== "string") return;
    const now = Date.now();
    if (now - (this.typingAt.get(me) ?? 0) < 2000) return;
    this.typingAt.set(me, now);
    // Typing is a form of sending: the channel must exist and the person must be able to send there (not timed out).
    try {
      if (!can(this.viewChannel(me, data.channelId), P.send)) return;
    } catch {
      return;
    }
    this.broadcastTo(data.channelId, { type: "typing", channelId: data.channelId, userId: me });
  }

  private frames = new WeakMap<WebSocket, { start: number; n: number }>();

  /** True once a socket has sent more than FRAME_BURST frames inside one FRAME_WINDOW_MS window. */
  private frameFlood(ws: WebSocket): boolean {
    const now = Date.now();
    let f = this.frames.get(ws);
    if (!f || now - f.start > FRAME_WINDOW_MS) {
      f = { start: now, n: 0 };
      this.frames.set(ws, f);
    }
    return ++f.n > FRAME_BURST;
  }

  webSocketClose(ws: WebSocket, code: number): void {
    this.ctx.waitUntil(this.flushUsage());
    this.socketGone(ws);
    // 1005, 1006 and 1015 are reserved: they can be reported but never sent in a close frame.
    ws.close(code === 1005 || code === 1006 || code === 1015 ? 1000 : code);
  }

  /** Errors (and closes) of a socket: hand its call seat to another socket or start the grace period. */
  webSocketError(ws: WebSocket): void {
    this.ctx.waitUntil(this.flushUsage());
    this.socketGone(ws);
  }

  private socketGone(ws: WebSocket): void {
    if (this.voice.onSocketGone(ws)) this.ctx.waitUntil(this.armSweep(Date.now() + 45_000));
  }

  private broadcast(event: object, exceptUserId?: string): void {
    const text = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as { userId?: string; botId?: string } | null;
      if (a?.botId) continue; // bots never receive guild events
      if (exceptUserId && a?.userId === exceptUserId) continue;
      try {
        ws.send(text);
      } catch {
        /* closing */
      }
    }
  }

  /** The free-plan day budget is a hard stop, not just a warning. Checked against D1 at most once a minute. */
  private async overBudget(force = false): Promise<{
    messages: boolean;
    r2Puts: boolean;
    voice: boolean;
    plain: boolean;
    botsOff: boolean;
    pushCapped: boolean;
  }> {
    const now = Date.now();
    if (force || now - this.budget.at > 60_000) {
      const e = await exceeded(this.env, force).catch(() => null);
      const pending = this.voice.pendingKb;
      this.budget = {
        at: now,
        messages: e?.messages ?? false,
        r2Puts: e?.r2Puts ?? false,
        voice: e?.voice ?? false,
        plain: e?.plain ?? false,
        botsOff: e?.botsOff ?? false,
        pushCapped: e?.pushCapped ?? false,
        dayKb: (e?.voiceDayKb ?? 0) + pending,
        monthKb: (e?.voiceMonthKb ?? 0) + pending,
        totalAt: this.voice.totalKb,
      };
    }
    return this.budget;
  }

  /** Fraction of the binding voice cap used right now (D1 as of the last read plus this object's own accrual since). */
  private voiceBudget(): { fraction: number; capKb: number } {
    const extra = Math.max(0, this.voice.totalKb - this.budget.totalAt);
    const day = (this.budget.dayKb + extra) / DAILY_BUDGET.voiceKb;
    const month = (this.budget.monthKb + extra) / MONTHLY_VOICE_KB;
    return month > day ? { fraction: month, capKb: MONTHLY_VOICE_KB } : { fraction: day, capKb: DAILY_BUDGET.voiceKb };
  }

  private countMessage(weight = 1): void {
    this.pendingMsgs += weight;
    if (this.pendingMsgs + this.pendingPuts >= 25) this.ctx.waitUntil(this.flushUsage());
  }

  private async flushUsage(): Promise<void> {
    const messages = this.pendingMsgs;
    const r2Puts = this.pendingPuts;
    const voiceKb = Math.floor(this.voice.pendingKb);
    const plainPosts = this.pendingPlain;
    if (!messages && !r2Puts && !voiceKb && !plainPosts) return;
    this.pendingMsgs = 0;
    this.pendingPuts = 0;
    this.pendingPlain = 0;
    this.voice.pendingKb -= voiceKb;
    await addUsage(this.env, { messages, r2Puts, voiceKb, plainPosts }).catch(() => {
      this.pendingMsgs += messages;
      this.pendingPuts += r2Puts;
      this.pendingPlain += plainPosts;
      this.voice.pendingKb += voiceKb;
    });
  }

  /** The caller's context, or 404 when they are not in this guild. */
  private member(userId: string): MemberContext {
    if (!isMember(this.sql, userId)) fail(404, "Not found.");
    return memberContext(this.sql, userId);
  }

  /** Channel exists and the caller can see it (404 otherwise, the same answer for both). Returns their permissions. */
  private viewChannel(userId: string, channelId: string): number {
    const perms = channelPerms(this.sql, userId, channelId);
    if (!can(perms, P.view) || !this.sql.exec("SELECT 1 FROM channels WHERE id = ?1", channelId).toArray().length) {
      fail(404, "Not found.");
    }
    return perms;
  }

  /** @everyone has no role above it, so only the owner or an admin may change it (and never past what they hold). */
  private canManageEveryone(ctx: MemberContext, newPerms: number): boolean {
    if (ctx.isOwner) return true;
    const mine = compute(ctx, []);
    return (mine & P.admin) !== 0 || ((mine & P.manageRoles) !== 0 && (newPerms & ~mine) === 0);
  }

  private viewerMap(): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const c of this.sql.exec("SELECT id FROM channels").toArray()) {
      out.set(c.id as string, new Set(viewers(this.sql, c.id as string)));
    }
    return out;
  }

  /** Did anyone lose access to a channel since `before`? Then clients must rotate that channel's key. */
  private lostChannels(before: Map<string, Set<string>>): string[] {
    const now = this.viewerMap();
    const out: string[] = [];
    for (const [channel, users] of before) {
      const after = now.get(channel);
      for (const u of users) {
        if (!after?.has(u)) {
          out.push(channel);
          break;
        }
      }
    }
    return out;
  }

  /** Anyone lost a channel since `before`: flag those channels for rotation and say so. */
  private flagLostView(before: Map<string, Set<string>>): boolean {
    const lost = this.lostChannels(before);
    if (lost.length) markRotatePending(this.sql, lost);
    return lost.length > 0;
  }

  /** Sends only to sockets whose owner can see the channel right now (recomputed, never cached in the socket). */
  private broadcastTo(channelId: string, event: object): void {
    const text = JSON.stringify(event);
    // Permissions are worked out once per person per call, not once per socket (several tabs, many members).
    const sees = new Map<string, boolean>();
    for (const ws of this.ctx.getWebSockets()) {
      const u = (ws.deserializeAttachment() as { userId?: string } | null)?.userId;
      if (!u) continue;
      let ok = sees.get(u);
      if (ok === undefined) sees.set(u, (ok = can(channelPerms(this.sql, u, channelId), P.view)));
      if (!ok) continue;
      try {
        ws.send(text);
      } catch {
        /* closing */
      }
    }
  }

  /** The hooks guild-mod.ts needs (the DO's sql handle and a few private helpers). */
  private modHost(): ModHost {
    return (this.host ??= {
      sql: this.sql,
      audit: this.audit,
      state: this.modState,
      member: (u) => this.member(u),
      viewChannel: (u, c) => this.viewChannel(u, c),
      authorize: (a, n, t) => this.check(a, n, t),
      take: (u) => this.take(u),
      removeMember: (u, by) => this.dropMember(u, by ?? u),
      recheckVoice: () => this.voice.recheck(),
      broadcastAll: (e) => this.broadcast(e),
      broadcastTo: (c, e) => this.broadcastTo(c, e),
      sendTo: (u, e) => this.sendTo(u, e),
      sendWhere: (pred, e) => {
        const text = JSON.stringify(e);
        const seen = new Map<string, boolean>();
        for (const ws of this.ctx.getWebSockets()) {
          const u = (ws.deserializeAttachment() as Attachment | null)?.userId;
          if (!u) continue;
          let ok = seen.get(u);
          if (ok === undefined) seen.set(u, (ok = pred(u)));
          if (!ok) continue;
          try {
            ws.send(text);
          } catch {
            /* closing */
          }
        }
      },
    });
  }

  private sendTo(userId: string, event: object): void {
    const text = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      if ((ws.deserializeAttachment() as Attachment | null)?.userId !== userId) continue;
      try {
        ws.send(text);
      } catch {
        /* closing */
      }
    }
  }

  private broadcastAll(event: object): void {
    // Roles, overrides and channels changed: seats must follow the new permissions.
    if ((event as { type?: string }).type === "structure") this.voice.recheck();
    this.broadcast(event);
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

function toMessage(r: Row, mentions?: MessageMentions): GuildMessage {
  const plain = (r.epoch as number) === 0 && isIntegrationAuthor(String(r.author_id));
  return {
    ...(plain ? { plain: true as const, authorName: String(r.client_id).slice(2) } : {}),
    id: r.id as number,
    channelId: r.channel_id as string,
    authorId: r.author_id as string,
    body: r.body as string,
    replyTo: (r.reply_to as number | null) ?? null,
    createdAt: r.created_at as number,
    editedAt: (r.edited_at as number | null) ?? null,
    reactions: r.reactions ? JSON.parse(r.reactions as string) : {},
    epoch: r.epoch as number,
    clientId: r.client_id as string,
    mentions: mentions ?? { users: [], roles: [], everyone: false },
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
  "addMember",
  "setOwner",
  "removeMember",
  "authorize",
  "members",
  "setNickname",
  "structure",
  "listChannels",
  "createChannel",
  "editChannel",
  "deleteChannel",
  "createCategory",
  "createRole",
  "editRole",
  "deleteRole",
  "assignRole",
  "setOverride",
  "overrides",
  "getKeys",
  "keyless",
  "viewerIds",
  "putSeals",
  "rotate",
  "send",
  "list",
  "getPushPrefs",
  "setPushPrefs",
  "edit",
  "remove",
  "react",
  "markRead",
  "auditPage",
  "timeoutMember",
  "liftTimeout",
  "checkKick",
  "kickMember",
  "checkBan",
  "banMember",
  "recordUnban",
  "bulkDelete",
  "report",
  "reports",
  "handleReport",
  "rejectSeal",
  "setAutomod",
  "setServerSettings",
  "recordInvite",
  "listWebhooks",
  "createWebhook",
  "rotateWebhook",
  "deleteWebhook",
  "hookPost",
  "listBots",
  "createBot",
  "rotateBot",
  "deleteBot",
  "botCommands",
  "botMessage",
  "botRespond",
  "pinMessage",
  "unpinMessage",
  "listPins",
  "reserveUpload",
  "chunkAllowed",
  "stillWritable",
  "completeUpload",
  "readableKey",
  "deleteUpload",
  "exportFor",
  "anonymize",
  "destroy",
  "voiceJoin",
  "voiceLeave",
  "voiceModerate",
  "voiceState",
  "voiceCheckPull",
  "voiceBindPulls",
  "voiceClosePulls",
] as const;
for (const name of RPC_METHODS) {
  const original = Guild.prototype[name] as (...args: unknown[]) => unknown;
  (Guild.prototype as unknown as Record<string, unknown>)[name] = async function (this: Guild, ...args: unknown[]) {
    try {
      return await original.apply(this, args);
    } catch (err) {
      const m = err instanceof Error ? err.message.match(/^\[(\d{3})(?:\|(\w+))?\] (.*)$/) : null;
      if (m) return { [GUILD_ERROR]: [Number(m[1]), m[3], m[2]] };
      throw err;
    }
  };
}
