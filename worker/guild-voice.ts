import { can, outranks, P } from "../shared/permissions";
import { channelPerms, isMember, memberContext } from "./guild-structure";
import type { Env } from "./env";
import { exceeded } from "./usage";

/**
 * Voice channel state for one Guild Durable Object. Membership (who is in which channel) lives in SQLite
 * (`voice`, written on join, leave, move and moderation only). Self mute and deafen live in the socket attachment
 * (`voice: {m, d}` on the ONE socket bound to the call): zero row writes, and gone when the socket is gone.
 * Media never touches the Worker or this object; this is bookkeeping, permissions and an egress estimate.
 */

const VOICE_MAX = 10;
/** A dropped socket keeps its seat this long so a reconnect does not lose the call. */
const GRACE_MS = 45_000;
/** Server mute/deafen survives leaving and rejoining (or being moved) for this long, so rejoining is no way out. */
const MOD_KEEP_MS = 15 * 60_000;
/** Most times one session may pull the same remote session (re-pulls after a reconnect are normal, floods are not). */
const MAX_PULLS_PER_TARGET = 3;
/** Seats older than this are ghosts. */
const MAX_AGE_MS = 2 * 3_600_000;
/** While anyone is in a call, the alarm ticks this often (reconcile, accrue, enforce caps). */
export const TICK_MS = 5 * 60_000;
/**
 * Worst-case wire rate of one Opus stream, decimal kB/s: 64 kbps payload + about 20 kbps RTP/SRTP/UDP/IP overhead
 * = 84 kbps = 10.5 kB/s. Clients must clamp their bitrate to 64 kbps (the server cannot see it).
 */
const KB_PER_STREAM_SEC = 10.5;

export interface Attachment {
  userId: string;
  sid: string;
  voice?: { m: boolean; d: boolean };
}

export interface Participant {
  userId: string;
  channelId: string;
  sessionId: string;
  joinedAt: number;
  selfMuted: boolean;
  selfDeafened: boolean;
  /** Muted by a moderator OR because the person lacks the speak permission. */
  srvMuted: boolean;
  srvDeafened: boolean;
}

interface Host {
  ctx: DurableObjectState;
  sql: SqlStorage;
  env: Env;
  broadcastTo(channelId: string, event: object): void;
  sendTo(userId: string, event: object): void;
  /** Cached (60 s) day/month voice budget check. */
  voiceOver(): Promise<boolean>;
  flush(): void;
}

/** Same marker format as guild.ts: the Guild turns "[status] text" errors into HTTP answers. */
function fail(status: number, message: string): never {
  throw new Error(`[${status}] ${message}`);
}

interface VRow {
  user_id: string;
  channel_id: string;
  session_id: string;
  joined_at: number;
  srv_muted: number;
  srv_deafened: number;
  perm_muted: number;
  grace_until: number | null;
}

type Flags = { m: boolean; d: boolean };

/** In-memory limiter: at most `limit` hits per `windowMs` per key. */
class Limiter {
  private hits = new Map<string, number[]>();
  constructor(
    private limit: number,
    private windowMs: number,
  ) {}
  take(key: string): boolean {
    const now = Date.now();
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.limit) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 2000) this.hits.clear();
    return true;
  }
}

export class VoiceHub {
  /** Egress estimate not yet added to the daily meter (decimal kB). */
  pendingKb = 0;
  /** Self flags of people in their grace period (lost on eviction; the client re-sends on reconnect). */
  private graceSelf = new Map<string, Flags>();
  private selfLimit = new Limiter(6, 10_000);
  private modLimit = new Limiter(30, 60_000);
  private pullLimit = new Limiter(60, 5 * 60_000);
  /** Pulls per (own session, pulled session): one real subscription each, so repeats are an egress multiplier. */
  private pulls = new Map<string, Map<string, number>>();

  constructor(private h: Host) {
    h.sql.exec(`
      CREATE TABLE IF NOT EXISTS voice (
        user_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, session_id TEXT NOT NULL, joined_at INTEGER NOT NULL,
        srv_muted INTEGER NOT NULL DEFAULT 0, srv_deafened INTEGER NOT NULL DEFAULT 0,
        perm_muted INTEGER NOT NULL DEFAULT 0, grace_until INTEGER
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS voice_mod (
        user_id TEXT PRIMARY KEY, srv_muted INTEGER NOT NULL, srv_deafened INTEGER NOT NULL, until INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS voice_acc (channel_id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
    `);
  }

  // ---------- helpers ----------

  private rows(channelId?: string): VRow[] {
    const q = channelId
      ? this.h.sql.exec("SELECT * FROM voice WHERE channel_id = ?1", channelId)
      : this.h.sql.exec("SELECT * FROM voice");
    return q.toArray() as unknown as VRow[];
  }

  private row(userId: string): VRow | undefined {
    return this.h.sql.exec("SELECT * FROM voice WHERE user_id = ?1", userId).toArray()[0] as unknown as
      VRow | undefined;
  }

  hasRows(): boolean {
    return this.h.sql.exec("SELECT 1 FROM voice LIMIT 1").toArray().length > 0;
  }

  private sockets(userId: string): { ws: WebSocket; a: Attachment }[] {
    const out: { ws: WebSocket; a: Attachment }[] = [];
    for (const ws of this.h.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.userId === userId) out.push({ ws, a });
    }
    return out;
  }

  private openUsers(): Set<string | undefined> {
    return new Set(this.h.ctx.getWebSockets().map((ws) => (ws.deserializeAttachment() as Attachment | null)?.userId));
  }

  private selfFlags(): Map<string, Flags> {
    const out = new Map<string, Flags>();
    for (const ws of this.h.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.voice) out.set(a.userId, a.voice);
    }
    return out;
  }

  private toParticipant(r: VRow, flags: Map<string, Flags>): Participant {
    const f = flags.get(r.user_id) ?? this.graceSelf.get(r.user_id) ?? { m: false, d: false };
    return {
      userId: r.user_id,
      channelId: r.channel_id,
      sessionId: r.session_id,
      joinedAt: r.joined_at,
      selfMuted: f.m,
      selfDeafened: f.d,
      srvMuted: !!r.srv_muted || !!r.perm_muted,
      srvDeafened: !!r.srv_deafened,
    };
  }

  private announce(userId: string): void {
    const r = this.row(userId);
    if (!r) return;
    this.h.broadcastTo(r.channel_id, {
      type: "voice",
      channelId: r.channel_id,
      userId,
      state: this.toParticipant(r, this.selfFlags()),
    });
  }

  /** Adds egress for the time since the last accrual using the CURRENT head-count (call before it changes). */
  private accrue(channelId: string, now = Date.now()): void {
    const n = this.rows(channelId).length;
    const acc = this.h.sql.exec("SELECT at FROM voice_acc WHERE channel_id = ?1", channelId).toArray()[0]?.at as
      number | undefined;
    if (acc !== undefined && n > 1) {
      const dt = Math.min(Math.max(now - acc, 0), 3_600_000) / 1000;
      this.pendingKb += n * (n - 1) * dt * KB_PER_STREAM_SEC;
    }
    if (n > 0) this.h.sql.exec("INSERT OR REPLACE INTO voice_acc (channel_id, at) VALUES (?1, ?2)", channelId, now);
    else this.h.sql.exec("DELETE FROM voice_acc WHERE channel_id = ?1", channelId);
    if (this.pendingKb >= 1000) this.h.flush();
  }

  // ---------- join / leave ----------

  join(userId: string, channelId: string, sessionId: string): { state: Participant; participants: Participant[] } {
    const { h } = this;
    if (!isMember(h.sql, userId)) fail(404, "Not found.");
    const perms = channelPerms(h.sql, userId, channelId);
    const ch = h.sql.exec("SELECT type FROM channels WHERE id = ?1", channelId).toArray()[0];
    if (!can(perms, P.view) || !ch) fail(404, "Not found.");
    if (ch.type !== "voice") fail(400, "That is not a voice channel.");
    if (!can(perms, P.connect)) fail(403, "You don't have permission to do that.");
    const mine = this.sockets(userId);
    if (!mine.length) fail(409, "Open the server connection first.");
    if (this.row(userId)) this.leave(userId);
    if (this.rows(channelId).length >= VOICE_MAX) fail(409, "This voice channel is full.");

    const kept = h.sql
      .exec("SELECT srv_muted, srv_deafened FROM voice_mod WHERE user_id = ?1 AND until > ?2", userId, Date.now())
      .toArray()[0] as { srv_muted: number; srv_deafened: number } | undefined;
    h.sql.exec("DELETE FROM voice_mod WHERE user_id = ?1", userId);
    this.accrue(channelId);
    h.sql.exec(
      "INSERT INTO voice (user_id, channel_id, session_id, joined_at, perm_muted, srv_muted, srv_deafened) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
      userId,
      channelId,
      sessionId,
      Date.now(),
      can(perms, P.speak) ? 0 : 1,
      kept?.srv_muted ?? 0,
      kept?.srv_deafened ?? 0,
    );
    this.accrue(channelId);
    this.bind(userId, mine[mine.length - 1].a.sid, { m: false, d: false });
    this.announce(userId);
    const flags = this.selfFlags();
    const participants = this.rows(channelId).map((r) => this.toParticipant(r, flags));
    return { state: participants.find((p) => p.userId === userId)!, participants };
  }

  /** Marks the socket `sid` as the call's socket and unmarks every other socket of that user. */
  private bind(userId: string, sid: string, flags: Flags): void {
    for (const s of this.sockets(userId)) {
      const a = { ...s.a };
      if (a.sid === sid) a.voice = flags;
      else delete a.voice;
      s.ws.serializeAttachment(a);
    }
    this.graceSelf.delete(userId);
  }

  /** Removes the person's seat. `reason` set means it was forced: they are told (they may not see the channel any more). */
  leave(userId: string, reason?: string): { sessionId: string; channelId: string } | null {
    const r = this.row(userId);
    if (!r) return null;
    this.accrue(r.channel_id);
    this.h.sql.exec("DELETE FROM voice WHERE user_id = ?1", userId);
    this.pulls.delete(r.session_id);
    // Expired keeps are only ever read by user, so prune them here: nothing else runs once the channel is empty.
    this.h.sql.exec("DELETE FROM voice_mod WHERE until <= ?1", Date.now());
    if ((r.srv_muted || r.srv_deafened) && reason !== "removed")
      this.h.sql.exec(
        "INSERT OR REPLACE INTO voice_mod (user_id, srv_muted, srv_deafened, until) VALUES (?1, ?2, ?3, ?4)",
        userId,
        r.srv_muted,
        r.srv_deafened,
        Date.now() + MOD_KEEP_MS,
      );
    this.accrue(r.channel_id);
    for (const s of this.sockets(userId)) {
      if (!s.a.voice) continue;
      const a = { ...s.a };
      delete a.voice;
      s.ws.serializeAttachment(a);
    }
    this.graceSelf.delete(userId);
    this.h.broadcastTo(r.channel_id, { type: "voice", channelId: r.channel_id, userId, state: null });
    if (reason) this.h.sendTo(userId, { type: "voice-ended", channelId: r.channel_id, reason });
    if (!this.rows(r.channel_id).length) this.h.flush();
    return { sessionId: r.session_id, channelId: r.channel_id };
  }

  // ---------- sockets ----------

  /** A new guild socket opened: if the person has a seat nobody holds (reconnect, wake), this socket takes it. */
  onSocketOpen(userId: string, sid: string): void {
    const r = this.row(userId);
    if (!r) return;
    if (this.sockets(userId).some((s) => s.a.sid !== sid && s.a.voice)) return;
    this.bind(userId, sid, this.graceSelf.get(userId) ?? { m: false, d: false });
    if (r.grace_until !== null) this.h.sql.exec("UPDATE voice SET grace_until = NULL WHERE user_id = ?1", userId);
    this.announce(userId);
  }

  /** Returns true when a grace period started (the caller then arms the scheduler). */
  onSocketGone(ws: WebSocket): boolean {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a?.voice) return false;
    if (!this.row(a.userId)) return false;
    const others = this.sockets(a.userId).filter((s) => s.a.sid !== a.sid);
    if (others.length) {
      this.bind(a.userId, others[others.length - 1].a.sid, a.voice);
      return false;
    }
    this.graceSelf.set(a.userId, a.voice);
    this.h.sql.exec("UPDATE voice SET grace_until = ?2 WHERE user_id = ?1", a.userId, Date.now() + GRACE_MS);
    return true;
  }

  /** Socket message `{type:"voice-self", muted?, deafened?}`; only the bound socket counts. */
  onSelf(ws: WebSocket, data: { muted?: unknown; deafened?: unknown }): void {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a?.voice || !this.row(a.userId)) return;
    const hasM = typeof data.muted === "boolean";
    const hasD = typeof data.deafened === "boolean";
    if (!hasM && !hasD) return;
    if (!this.selfLimit.take(a.userId)) return;
    const next = {
      m: hasM ? (data.muted as boolean) : a.voice.m,
      d: hasD ? (data.deafened as boolean) : a.voice.d,
    };
    if (next.m === a.voice.m && next.d === a.voice.d) return;
    ws.serializeAttachment({ ...a, voice: next });
    this.announce(a.userId);
  }

  // ---------- moderation ----------

  moderate(
    actor: string,
    target: string,
    patch: { srvMuted?: boolean; srvDeafened?: boolean; moveTo?: string },
  ): { participant: Participant | null } {
    const { h } = this;
    if (!isMember(h.sql, actor)) fail(404, "Not found.");
    const r = this.row(target);
    if (!r) fail(404, "Not found.");
    const perms = channelPerms(h.sql, actor, r.channel_id);
    if (!can(perms, P.view)) fail(404, "Not found.");
    if (!this.modLimit.take(actor)) fail(429, "You're doing that too fast.");
    if ((patch.srvMuted !== undefined || patch.moveTo !== undefined) && !can(perms, P.muteOthers))
      fail(403, "You don't have permission to do that.");
    if (patch.srvDeafened !== undefined && !can(perms, P.deafenOthers))
      fail(403, "You don't have permission to do that.");
    if (target !== actor && !outranks(memberContext(h.sql, actor), memberContext(h.sql, target)))
      fail(403, "You can't do that to someone with an equal or higher role.");
    // No self-service: a moderator muted by a higher rank must not lift it from their own seat.
    if (target === actor && (patch.srvMuted !== undefined || patch.srvDeafened !== undefined))
      fail(403, "You can't do that to yourself.");

    if (patch.moveTo !== undefined) {
      const dest = patch.moveTo;
      const type = h.sql.exec("SELECT type FROM channels WHERE id = ?1", dest).toArray()[0]?.type;
      if (!type || !can(channelPerms(h.sql, actor, dest), P.view)) fail(404, "Not found.");
      if (type !== "voice") fail(400, "That is not a voice channel.");
      if (!can(channelPerms(h.sql, target, dest), P.connect)) fail(403, "They can't join that channel.");
      if (dest !== r.channel_id && this.rows(dest).length >= VOICE_MAX) fail(409, "This voice channel is full.");
      this.leave(target);
      h.sendTo(target, { type: "voice-moved", channelId: dest, fromChannelId: r.channel_id });
      return { participant: null };
    }
    if (patch.srvMuted !== undefined)
      h.sql.exec("UPDATE voice SET srv_muted = ?2 WHERE user_id = ?1", target, patch.srvMuted ? 1 : 0);
    if (patch.srvDeafened !== undefined)
      h.sql.exec("UPDATE voice SET srv_deafened = ?2 WHERE user_id = ?1", target, patch.srvDeafened ? 1 : 0);
    this.announce(target);
    return { participant: this.toParticipant(this.row(target)!, this.selfFlags()) };
  }

  // ---------- reads and checks ----------

  state(userId: string): { channels: Record<string, Participant[]>; maxParticipants: number } {
    if (!isMember(this.h.sql, userId)) fail(404, "Not found.");
    const flags = this.selfFlags();
    const seen = new Map<string, boolean>();
    const channels: Record<string, Participant[]> = {};
    for (const r of this.rows()) {
      let ok = seen.get(r.channel_id);
      if (ok === undefined) {
        ok = can(channelPerms(this.h.sql, userId, r.channel_id), P.view);
        seen.set(r.channel_id, ok);
      }
      if (ok) (channels[r.channel_id] ??= []).push(this.toParticipant(r, flags));
    }
    return { channels, maxParticipants: VOICE_MAX };
  }

  /** Worker /tracks pull check: caller sits in `channelId` with `sessionId`; every pulled session is in the same channel. */
  async checkPull(userId: string, channelId: string, sessionId: string, pulls: string[]): Promise<void> {
    const { h } = this;
    const me = this.row(userId);
    if (!me || me.channel_id !== channelId || me.session_id !== sessionId)
      fail(403, "You are not in this voice channel.");
    if (!this.pullLimit.take(userId)) fail(429, "Too many voice requests. Please wait a moment.");
    if (await h.voiceOver()) fail(429, "Voice is paused to stay inside the free plan. Try again later.");
    if (me.srv_deafened) fail(403, "You are server deafened.");
    const bySession = new Map(this.rows(channelId).map((r) => [r.session_id, r]));
    for (const s of pulls) {
      const t = bySession.get(s);
      if (!t || t.user_id === userId || t.srv_muted || t.perm_muted) fail(403, "You can't listen to that.");
    }
    // Egress is metered as N x (N-1) streams: subscribing to the same track again and again would multiply the
    // real egress past the meter.
    const mine = this.pulls.get(sessionId) ?? new Map<string, number>();
    if (pulls.some((s) => (mine.get(s) ?? 0) >= MAX_PULLS_PER_TARGET)) fail(429, "Too many voice requests.");
    for (const s of pulls) mine.set(s, (mine.get(s) ?? 0) + 1);
    this.pulls.set(sessionId, mine);
  }

  // ---------- permission drift ----------

  recheck(): void {
    for (const r of this.rows()) {
      const ch = this.h.sql.exec("SELECT type FROM channels WHERE id = ?1", r.channel_id).toArray()[0];
      const perms = channelPerms(this.h.sql, r.user_id, r.channel_id);
      if (
        !isMember(this.h.sql, r.user_id) ||
        !ch ||
        ch.type !== "voice" ||
        !can(perms, P.view) ||
        !can(perms, P.connect)
      ) {
        this.leave(r.user_id, "removed");
        continue;
      }
      const pm = can(perms, P.speak) ? 0 : 1;
      if (pm !== r.perm_muted) {
        this.h.sql.exec("UPDATE voice SET perm_muted = ?2 WHERE user_id = ?1", r.user_id, pm);
        this.announce(r.user_id);
      }
    }
  }

  // ---------- scheduler ----------

  /** Next time the alarm must run for voice, or null (then the object can hibernate). */
  nextDeadline(): number | null {
    if (!this.hasRows()) return null;
    const g = this.h.sql.exec("SELECT MIN(grace_until) AS t FROM voice WHERE grace_until IS NOT NULL").one().t as
      number | null;
    const tick = Date.now() + TICK_MS;
    return g !== null ? Math.min(g, tick) : tick;
  }

  /** Seats whose person has no open socket and no grace period yet (after eviction or a deploy) get one. */
  reconcileOnWake(): boolean {
    let started = false;
    const open = this.openUsers();
    for (const r of this.rows()) {
      if (!open.has(r.user_id) && r.grace_until === null) {
        this.h.sql.exec("UPDATE voice SET grace_until = ?2 WHERE user_id = ?1", r.user_id, Date.now() + GRACE_MS);
        started = true;
      }
    }
    return started;
  }

  /** Alarm tick: drop ghosts, accrue egress, end calls when the budget is gone. */
  async tick(): Promise<void> {
    this.h.sql.exec("DELETE FROM voice_mod WHERE until <= ?1", Date.now());
    if (!this.hasRows()) return;
    const now = Date.now();
    const open = this.openUsers();
    for (const r of this.rows()) {
      if (r.joined_at < now - MAX_AGE_MS) this.leave(r.user_id, "expired");
      else if (!open.has(r.user_id)) {
        if (r.grace_until === null)
          this.h.sql.exec("UPDATE voice SET grace_until = ?2 WHERE user_id = ?1", r.user_id, now + GRACE_MS);
        else if (r.grace_until <= now) this.leave(r.user_id, "disconnected");
      } else if (r.grace_until !== null) {
        this.h.sql.exec("UPDATE voice SET grace_until = NULL WHERE user_id = ?1", r.user_id);
      }
    }
    for (const c of new Set(this.rows().map((r) => r.channel_id))) this.accrue(c, now);
    this.h.flush();
    const over = await exceeded(this.h.env)
      .then((e) => e.voice)
      .catch(() => false);
    if (over) for (const r of this.rows()) this.leave(r.user_id, "limit");
  }
}
