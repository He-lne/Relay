import { dayKey } from "../shared/day";
import { can, outranks, P } from "../shared/permissions";
import { channelPerms, isMember, memberContext } from "./guild-structure";
import type { Env } from "./env";
import { CRITICAL_AT, egressLevel, WARN_AT, type EgressLevel } from "./usage";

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
/** Seats older than this are ghosts. */
const MAX_AGE_MS = 2 * 3_600_000;
/** While anyone is in a call, the alarm ticks this often (reconcile, accrue, enforce caps). */
export const TICK_MS = 5 * 60_000;
/** ... and this often while any video/screen pull is active (a 4K stream burns about 2.75 MB/s per viewer). */
export const VIDEO_TICK_MS = 60_000;
/**
 * Wire factor for declared video bitrates: declared `maxKbps` is only a target (keyframes, RTX, probing padding),
 * so 1.2 until measured in the manual matrix (voice uses its own 10.5 kB/s figure above).
 */
export const VIDEO_OVERHEAD = 1.2;
/** Socket frame cap for `voice-media` (descriptors do not fit the 200 characters every other message gets). */
export const VOICE_MEDIA_FRAME_MAX = 600;
/** The audio track every seat publishes (Phase 5 client constant). Always allowed, never needs a descriptor. */
export const AUDIO_TRACK = "audio";
export const TRACK_NAME_RE = /^[\w .:+-]{1,64}$/;
export const CAMERA_MAX_KBPS = 2500;
export const SCREEN_MAX_KBPS = 12_000;
/** 4K ceiling: only with the confirm4k flag and the `stream` permission (4K60 is quality-clamped to this). */
export const SCREEN_4K_MAX_KBPS = 20_000;
export const SCREEN_AUDIO_MAX_KBPS = 64;
/** Remote videos (camera or screen) one viewer may pull at once, and their declared sum. */
export const MAX_VIDEO_PULLS = 6;
export const MAX_VIEWER_KBPS = 30_000;
/** Screen shares per voice channel. */
export const MAX_SHARES = 2;
/** From WARN_AT on, new pulls of streams above this declared rate are refused (clients fall back to 1080p30). */
export const WARN_PULL_KBPS = 8000;
/** Admission control: a new pull is refused when the guild's whole rate x this many seconds exceeds what is left. */
export const ADMISSION_S = 600;
/** A pull reserved but never bound to an SFU mid is released by the tick after this long. */
const UNBOUND_PULL_MS = 10 * 60_000;
/** Viewer rate-reports over 1.5x the declared rate count; two distinct reporters force the stream closed. */
const ANOMALY_FACTOR = 1.5;
const REPORTERS_TO_CLOSE = 2;
/** A report only counts from a viewer whose SFU pull is bound and at least this old (no drive-by reports). */
const REPORT_MIN_PULL_AGE_MS = 5000;
/** Reports expire: two spikes an hour apart are not a lying publisher. */
const REPORT_TTL_MS = 10 * 60_000;
/** A reported rate is charged at most this many times the declared rate (a viewer cannot burn the meter with a huge number). */
const REPORT_MAX_FACTOR = 3;
/**
 * Worst-case wire rate of one Opus stream, decimal kB/s: 64 kbps payload + about 20 kbps RTP/SRTP/UDP/IP overhead
 * = 84 kbps = 10.5 kB/s. Clients must clamp their bitrate to 64 kbps (the server cannot see it).
 */
const KB_PER_STREAM_SEC = 10.5;

export interface Attachment {
  userId: string;
  sid: string;
  /** Username, shown to bots that a person invokes (set by the Worker). */
  name?: string;
  voice?: { m: boolean; d: boolean };
}

export type MediaKind = "camera" | "screen" | "screen-audio";
const KINDS: readonly MediaKind[] = ["camera", "screen", "screen-audio"];
/** What a seat publishes besides its mic: bound to its SFU track name. */
export interface Descriptor {
  kind: MediaKind;
  trackName: string;
  maxKbps: number;
}
export interface PullReq {
  sessionId: string;
  trackName: string;
}
interface PullRow {
  viewer_session: string;
  target_session: string;
  track_name: string;
  channel_id: string;
  kind: string;
  kbps: number;
  mid: string | null;
  since: number;
}

/** Metered wire rate of one active pull, decimal kB/s. Mic audio is covered by the head-count term, so 0 here. */
export function pullKbPerSec(kind: string, kbps: number): number {
  if (kind === "audio") return 0;
  if (kind === "screen-audio") return KB_PER_STREAM_SEC;
  return (kbps * VIDEO_OVERHEAD) / 8;
}
const DESCRIPTOR_ERRORS = { bad_descriptor: "That stream description is not valid." } as const;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const today = () => dayKey();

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
  /** Declared camera/screen streams (empty for audio-only). */
  media: Descriptor[];
}

interface Host {
  ctx: DurableObjectState;
  sql: SqlStorage;
  env: Env;
  broadcastTo(channelId: string, event: object): void;
  sendTo(userId: string, event: object): void;
  /**
   * Today's/30-day voice+video egress as a fraction of the binding cap (1 = full) and that cap in kB. Cached 60 s
   * on the Guild and kept current with this object's own accrual; `force` re-reads D1 (the tick does).
   */
  budget(force?: boolean): Promise<{ fraction: number; capKb: number }>;
  flush(): void;
  /** Flush the pending kB to D1 and wait for it (the tick needs the number before it decides). */
  flushNow(): Promise<void>;
  /** Server-initiated close (force) of a viewer's pulled tracks at the SFU. Fire and forget. */
  closeTracks(sessionId: string, mids: string[]): void;
}

/** Same marker format as guild.ts: the Guild turns "[status] text" errors into HTTP answers. */
function fail(status: number, message: string, code?: string): never {
  throw new Error(`[${status}${code ? `|${code}` : ""}] ${message}`);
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
  /** Everything accrued since this object woke (never reduced by flushes); lets the Guild keep its cache current. */
  totalKb = 0;
  private lastLevel: EgressLevel | undefined;
  /** Self flags of people in their grace period (lost on eviction; the client re-sends on reconnect). */
  private graceSelf = new Map<string, Flags>();
  private selfLimit = new Limiter(6, 10_000);
  private modLimit = new Limiter(30, 60_000);
  private pullLimit = new Limiter(60, 5 * 60_000);
  /** voice-media messages (descriptor sets and rate reports): 6 per 10 s per person. */
  private mediaLimit = new Limiter(6, 10_000);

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
      -- What each seat publishes besides its mic; a pull of any other track name is refused.
      CREATE TABLE IF NOT EXISTS voice_media (
        session_id TEXT NOT NULL, track_name TEXT NOT NULL, kind TEXT NOT NULL, max_kbps INTEGER NOT NULL,
        PRIMARY KEY (session_id, track_name)
      ) WITHOUT ROWID;
      -- The authoritative set of ACTIVE pulls (what the SFU is really sending); the meter reads it. Deleted on leave.
      CREATE TABLE IF NOT EXISTS voice_pull (
        viewer_session TEXT NOT NULL, target_session TEXT NOT NULL, track_name TEXT NOT NULL, channel_id TEXT NOT NULL,
        kind TEXT NOT NULL, kbps INTEGER NOT NULL, mid TEXT, since INTEGER NOT NULL,
        PRIMARY KEY (viewer_session, target_session, track_name)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS voice_pull_target ON voice_pull(target_session);
      CREATE TABLE IF NOT EXISTS voice_report (
        target_session TEXT NOT NULL, track_name TEXT NOT NULL, reporter TEXT NOT NULL, kbps INTEGER NOT NULL, at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (target_session, track_name, reporter)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS voice_strip (user_id TEXT PRIMARY KEY, day TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS voice_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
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

  private mediaOf(sessionId: string): Descriptor[] {
    return this.h.sql
      .exec(
        "SELECT kind, track_name AS trackName, max_kbps AS maxKbps FROM voice_media WHERE session_id = ?1 ORDER BY track_name",
        sessionId,
      )
      .toArray() as unknown as Descriptor[];
  }

  private allMedia(): Map<string, Descriptor[]> {
    const out = new Map<string, Descriptor[]>();
    const q = this.h.sql.exec(
      "SELECT session_id AS s, kind, track_name AS trackName, max_kbps AS maxKbps FROM voice_media ORDER BY track_name",
    );
    for (const m of q.toArray() as unknown as (Descriptor & { s: string })[]) {
      const list = out.get(m.s) ?? [];
      list.push({ kind: m.kind, trackName: m.trackName, maxKbps: m.maxKbps });
      out.set(m.s, list);
    }
    return out;
  }

  private toParticipant(r: VRow, flags: Map<string, Flags>, media: Map<string, Descriptor[]>): Participant {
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
      media: media.get(r.session_id) ?? [],
    };
  }

  private announce(userId: string): void {
    const r = this.row(userId);
    if (!r) return;
    this.h.broadcastTo(r.channel_id, {
      type: "voice",
      channelId: r.channel_id,
      userId,
      state: this.toParticipant(r, this.selfFlags(), this.allMedia()),
    });
  }

  /** Metered kB/s of one channel right now: voice N x (N-1) x 10.5 plus every active video/share-audio pull. */
  private channelRate(channelId: string): number {
    const n = this.rows(channelId).length;
    let rate = n > 1 ? n * (n - 1) * KB_PER_STREAM_SEC : 0;
    const q = this.h.sql.exec("SELECT kind, kbps FROM voice_pull WHERE channel_id = ?1", channelId);
    for (const p of q.toArray() as unknown as { kind: string; kbps: number }[]) rate += pullKbPerSec(p.kind, p.kbps);
    return rate;
  }

  /** The whole guild's rate (admission control looks at everything that is streaming, not one channel). */
  private totalRate(): number {
    const channels = this.h.sql.exec("SELECT DISTINCT channel_id AS c FROM voice").toArray();
    return channels.reduce((n, c) => n + this.channelRate(c.c as string), 0);
  }

  /**
   * Adds egress for the time since the last accrual at the CURRENT rate. The rate changes whenever a seat or a pull
   * does, so this runs BEFORE every join, leave, watch, unwatch and descriptor change (and on the tick).
   */
  private accrue(channelId: string, now = Date.now()): void {
    const n = this.rows(channelId).length;
    const acc = this.h.sql.exec("SELECT at FROM voice_acc WHERE channel_id = ?1", channelId).toArray()[0]?.at as
      number | undefined;
    if (acc !== undefined && n > 0) {
      const dt = Math.min(Math.max(now - acc, 0), 3_600_000) / 1000;
      const kb = this.channelRate(channelId) * dt;
      this.pendingKb += kb;
      this.totalKb += kb;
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
    const media = this.allMedia();
    const participants = this.rows(channelId).map((r) => this.toParticipant(r, flags, media));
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
    // Their own pulls: tell the SFU to stop sending (a frozen tab may never close them), then forget them. Pulls OF
    // their streams and everything they declared go with the seat.
    const mine = this.h.sql
      .exec("SELECT * FROM voice_pull WHERE viewer_session = ?1", r.session_id)
      .toArray() as unknown as PullRow[];
    this.dropPulls(mine);
    this.h.sql.exec("DELETE FROM voice_pull WHERE target_session = ?1", r.session_id);
    this.h.sql.exec("DELETE FROM voice_media WHERE session_id = ?1", r.session_id);
    this.h.sql.exec("DELETE FROM voice_report WHERE target_session = ?1", r.session_id);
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
    // Moderation also ends what already flows: a deafened viewer's pulls and a muted person's audio pulls stop.
    const stop = new Map<string, PullRow>();
    const keep = (p: PullRow) => stop.set(`${p.viewer_session}|${p.target_session}|${p.track_name}`, p);
    if (patch.srvDeafened)
      for (const p of h.sql.exec("SELECT * FROM voice_pull WHERE viewer_session = ?1", r.session_id).toArray())
        keep(p as unknown as PullRow);
    if (patch.srvMuted)
      for (const p of h.sql
        .exec("SELECT * FROM voice_pull WHERE target_session = ?1 AND kind IN ('audio', 'screen-audio')", r.session_id)
        .toArray())
        keep(p as unknown as PullRow);
    if (stop.size) {
      this.accrue(r.channel_id);
      this.dropPulls([...stop.values()], "moderated");
    }
    this.announce(target);
    return { participant: this.toParticipant(this.row(target)!, this.selfFlags(), this.allMedia()) };
  }

  // ---------- reads and checks ----------

  state(userId: string): { channels: Record<string, Participant[]>; maxParticipants: number } {
    if (!isMember(this.h.sql, userId)) fail(404, "Not found.");
    const flags = this.selfFlags();
    const media = this.allMedia();
    const seen = new Map<string, boolean>();
    const channels: Record<string, Participant[]> = {};
    for (const r of this.rows()) {
      let ok = seen.get(r.channel_id);
      if (ok === undefined) {
        ok = can(channelPerms(this.h.sql, userId, r.channel_id), P.view);
        seen.set(r.channel_id, ok);
      }
      if (ok) (channels[r.channel_id] ??= []).push(this.toParticipant(r, flags, media));
    }
    return { channels, maxParticipants: VOICE_MAX };
  }

  // ---------- egress level ----------

  /** Tells seated people when the egress level changes (a few times a day at most); the level survives eviction. */
  private noteLevel(level: EgressLevel): void {
    if (this.lastLevel === undefined) {
      const kv = this.h.sql.exec("SELECT v FROM voice_kv WHERE k = 'egress'").toArray()[0]?.v as string | undefined;
      this.lastLevel = (kv as EgressLevel | undefined) ?? "ok";
    }
    if (level === this.lastLevel) return;
    this.lastLevel = level;
    this.h.sql.exec("INSERT OR REPLACE INTO voice_kv (k, v) VALUES ('egress', ?1)", level);
    for (const r of this.rows()) this.h.sendTo(r.user_id, { type: "voice-egress", level });
  }

  /** The current level (cached budget, 60 s); announces a change to people in calls. */
  async egress(): Promise<EgressLevel> {
    const level = egressLevel((await this.h.budget()).fraction);
    this.noteLevel(level);
    return level;
  }

  // ---------- pulls (the authoritative active set) ----------

  private pullRow(viewer: string, target: string, track: string): PullRow | undefined {
    return this.h.sql
      .exec(
        "SELECT * FROM voice_pull WHERE viewer_session = ?1 AND target_session = ?2 AND track_name = ?3",
        viewer,
        target,
        track,
      )
      .toArray()[0] as unknown as PullRow | undefined;
  }

  private mediaRow(sessionId: string, track: string): Descriptor | undefined {
    return this.h.sql
      .exec(
        "SELECT kind, track_name AS trackName, max_kbps AS maxKbps FROM voice_media WHERE session_id = ?1 AND track_name = ?2",
        sessionId,
        track,
      )
      .toArray()[0] as unknown as Descriptor | undefined;
  }

  /** Deletes pull rows. Callers accrue first. `notify` tells each viewer why; `closeSfu` force-closes their mids. */
  private dropPulls(rows: PullRow[], notify?: string, closeSfu = true): void {
    if (!rows.length) return;
    const users = new Map(this.rows().map((v) => [v.session_id, v.user_id]));
    const mids = new Map<string, string[]>();
    for (const p of rows) {
      this.h.sql.exec(
        "DELETE FROM voice_pull WHERE viewer_session = ?1 AND target_session = ?2 AND track_name = ?3",
        p.viewer_session,
        p.target_session,
        p.track_name,
      );
      if (closeSfu && p.mid) mids.set(p.viewer_session, [...(mids.get(p.viewer_session) ?? []), p.mid]);
      const u = users.get(p.viewer_session);
      if (notify && u)
        this.h.sendTo(u, {
          type: "voice-pull-closed",
          sessionId: p.target_session,
          trackName: p.track_name,
          reason: notify,
        });
    }
    for (const [session, list] of mids) this.h.closeTracks(session, list);
  }

  /** Withdraws one declared stream: viewers of it are closed (accrued first), then the descriptor goes. */
  private removeMedia(sessionId: string, trackName: string, channelId: string, reason: string): void {
    const pulls = this.h.sql
      .exec("SELECT * FROM voice_pull WHERE target_session = ?1 AND track_name = ?2", sessionId, trackName)
      .toArray() as unknown as PullRow[];
    if (pulls.length) {
      this.accrue(channelId);
      this.dropPulls(pulls, reason);
    }
    this.h.sql.exec("DELETE FROM voice_media WHERE session_id = ?1 AND track_name = ?2", sessionId, trackName);
    this.h.sql.exec("DELETE FROM voice_report WHERE target_session = ?1 AND track_name = ?2", sessionId, trackName);
  }

  /** Closes every video/share-audio pull (the video budget is spent). Voice is untouched. */
  private closeAllVideo(reason: string): void {
    const pulls = this.h.sql.exec("SELECT * FROM voice_pull WHERE kind != 'audio'").toArray() as unknown as PullRow[];
    if (!pulls.length) return;
    for (const c of new Set(pulls.map((p) => p.channel_id))) this.accrue(c);
    this.dropPulls(pulls, reason);
  }

  /**
   * Worker /tracks check, before the SFU is called. `pulls` are the remote (session, track) pairs being subscribed to,
   * `local` the track names being published. Reserves the pulls (accruing first, so the old rate is charged up to now)
   * so the meter sees them from the moment the SFU starts sending; `bindPulls` adds the mids afterwards.
   */
  async checkPull(
    userId: string,
    channelId: string,
    sessionId: string,
    pulls: PullReq[],
    local: string[] = [],
  ): Promise<{ video: boolean }> {
    const { h } = this;
    const me = this.row(userId);
    if (!me || me.channel_id !== channelId || me.session_id !== sessionId)
      fail(403, "You are not in this voice channel.", "not_in_call");
    if (!this.pullLimit.take(userId)) fail(429, "Too many voice requests. Please wait a moment.", "rate_limited");
    // Publishing anything but the mic needs a descriptor, and a descriptor needs the video/stream bit.
    for (const name of local)
      if (name !== AUDIO_TRACK && !this.mediaRow(sessionId, name))
        fail(403, "Declare that stream before you publish it.", "undeclared");
    if (!pulls.length) return { video: false };

    const { fraction, capKb } = await h.budget();
    this.noteLevel(egressLevel(fraction));
    // The budget read awaited: the seat may have ended meanwhile, and a reservation for a gone seat would never be released.
    if (this.row(userId)?.session_id !== sessionId) fail(403, "You are not in this voice channel.", "not_in_call");
    if (fraction >= 1) fail(429, "Voice is paused to stay inside the free plan. Try again later.", "voice_limit");
    if (me.srv_deafened) fail(403, "You are server deafened.", "deafened");
    const bySession = new Map(this.rows(channelId).map((r) => [r.session_id, r]));
    const plan: { p: PullReq; kind: string; kbps: number }[] = [];
    for (const p of pulls) {
      const t = bySession.get(p.sessionId);
      if (!t || t.user_id === userId) fail(403, "You can't listen to that.", "forbidden");
      let kind = "audio";
      let kbps = 0;
      if (p.trackName !== AUDIO_TRACK) {
        const d = this.mediaRow(p.sessionId, p.trackName);
        if (!d) fail(403, "That stream isn't available.", "undeclared");
        kind = d.kind;
        kbps = d.maxKbps;
      }
      if ((kind === "audio" || kind === "screen-audio") && (t.srv_muted || t.perm_muted))
        fail(403, "You can't listen to that.", "forbidden");
      // A duplicate subscription is a second real egress the meter would charge once: refuse it. An unbound row (no
      // mid yet: a call that timed out) may be re-requested; the primary key keeps it charged exactly once.
      const dup = this.pullRow(sessionId, p.sessionId, p.trackName);
      if (dup && dup.mid !== null) fail(409, "You are already watching that.", "already_pulled");
      plan.push({ p, kind, kbps });
    }
    const videos = plan.filter((x) => x.kind === "camera" || x.kind === "screen");
    const metered = plan.filter((x) => x.kind !== "audio");
    if (metered.length) {
      if (fraction >= CRITICAL_AT) fail(429, "Video limit reached for today.", "video_limit");
      if (fraction >= WARN_AT && videos.some((x) => x.kbps > WARN_PULL_KBPS))
        fail(429, "Video limit reached for today at this quality. Lower the quality and try again.", "video_quality");
      const have = this.h.sql
        .exec(
          "SELECT target_session, track_name, kbps FROM voice_pull WHERE viewer_session = ?1 AND kind IN ('camera', 'screen')",
          sessionId,
        )
        .toArray() as unknown as { target_session: string; track_name: string; kbps: number }[];
      const planned = new Set(videos.map((x) => `${x.p.sessionId}|${x.p.trackName}`));
      const kept = have.filter((x) => !planned.has(`${x.target_session}|${x.track_name}`));
      if (kept.length + videos.length > MAX_VIDEO_PULLS)
        fail(429, `You can watch up to ${MAX_VIDEO_PULLS} videos at once.`, "too_many_videos");
      if (kept.reduce((n, x) => n + x.kbps, 0) + videos.reduce((n, x) => n + x.kbps, 0) > MAX_VIEWER_KBPS)
        fail(429, "That is more video than one person can watch at once.", "too_much_video");
      // Admission: what is already streaming plus this, for ten minutes, must fit in what is left of the video budget.
      const newRate = metered.reduce((n, x) => n + pullKbPerSec(x.kind, x.kbps), 0);
      if ((this.totalRate() + newRate) * ADMISSION_S > Math.max(0, CRITICAL_AT - fraction) * capKb)
        fail(429, "Video limit reached for today.", "video_limit");
    }
    if (metered.length) this.accrue(channelId); // the rate is about to step up
    const now = Date.now();
    for (const x of plan)
      h.sql.exec(
        "INSERT OR REPLACE INTO voice_pull (viewer_session, target_session, track_name, channel_id, kind, kbps, mid, since) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7)",
        sessionId,
        x.p.sessionId,
        x.p.trackName,
        channelId,
        x.kind,
        x.kbps,
        now,
      );
    return { video: metered.length > 0 };
  }

  /** After the SFU answered: remember each pull's mid (so a later `close` and a forced close can find it); drop refused ones. */
  bindPulls(
    userId: string,
    sessionId: string,
    bound: { sessionId: string; trackName: string; mid: string }[],
    failed: PullReq[],
  ): void {
    const me = this.row(userId);
    if (!me || me.session_id !== sessionId) return;
    const gone: PullRow[] = [];
    for (const x of failed) {
      const p = this.pullRow(sessionId, x.sessionId, x.trackName);
      if (p) gone.push(p);
    }
    if (gone.length) {
      this.accrue(me.channel_id);
      this.dropPulls(gone, undefined, false);
    }
    for (const x of bound)
      this.h.sql.exec(
        "UPDATE voice_pull SET mid = ?4 WHERE viewer_session = ?1 AND target_session = ?2 AND track_name = ?3",
        sessionId,
        x.sessionId,
        x.trackName,
        x.mid,
      );
  }

  /** The viewer closed tracks at the SFU (unwatch): stop charging them. Returns how many active pulls ended. */
  closePulls(userId: string, sessionId: string, mids: string[]): number {
    const me = this.row(userId);
    if (!me || me.session_id !== sessionId) return 0;
    const want = new Set(mids);
    const rows = (
      this.h.sql.exec("SELECT * FROM voice_pull WHERE viewer_session = ?1", sessionId).toArray() as unknown as PullRow[]
    ).filter((p) => p.mid !== null && want.has(p.mid));
    if (!rows.length) return 0;
    this.accrue(me.channel_id);
    this.dropPulls(rows, undefined, false);
    return rows.length;
  }

  // ---------- declared streams (socket message voice-media) ----------

  private mediaError(userId: string, code: string, message: string, trackName?: string): void {
    this.h.sendTo(userId, { type: "voice-media-error", code, message, ...(trackName ? { trackName } : {}) });
  }

  /**
   * Socket message `{type:"voice-media", op:"set", media:[{kind, trackName, maxKbps, confirm4k?}]}` replaces the
   * seat's declared streams (at most one per kind), or `{op:"rate-report", sessionId, trackName, kbps}` from a
   * viewer whose measured inbound rate is above what was declared. Only the call's bound socket counts. Every
   * refusal is a `voice-media-error {code, message, trackName?}` back to that person; success is the `voice`
   * event (with `media`) to everyone who can see the channel.
   */
  onMedia(ws: WebSocket, data: Record<string, unknown>): void {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a) return;
    const r = this.row(a.userId);
    if (!a.voice || !r) return this.mediaError(a?.userId ?? "", "not_in_call", "Join a voice channel first.");
    if (!this.mediaLimit.take(a.userId))
      return this.mediaError(a.userId, "rate_limited", "You're doing that too fast.");
    if (data.op === "rate-report") return this.onRateReport(a.userId, r, data);
    if (data.op !== undefined && data.op !== "set")
      return this.mediaError(a.userId, "bad_descriptor", "Unknown voice-media operation.");
    const parsed = this.parseDescriptors(data.media);
    if (typeof parsed === "string") return this.mediaError(a.userId, parsed, DESCRIPTOR_ERRORS[parsed]);
    const perms = channelPerms(this.h.sql, a.userId, r.channel_id);
    for (const d of parsed) {
      if (!can(perms, d.kind === "camera" ? P.video : P.stream))
        return this.mediaError(a.userId, "no_permission", "You don't have permission to do that.", d.trackName);
      if (d.kind === "camera" && d.maxKbps > CAMERA_MAX_KBPS)
        return this.mediaError(a.userId, "too_fast", `Cameras are capped at ${CAMERA_MAX_KBPS} kbps.`, d.trackName);
      if (d.kind === "screen-audio" && d.maxKbps > SCREEN_AUDIO_MAX_KBPS)
        return this.mediaError(
          a.userId,
          "too_fast",
          `Share audio is capped at ${SCREEN_AUDIO_MAX_KBPS} kbps.`,
          d.trackName,
        );
      if (d.kind === "screen") {
        if (d.maxKbps > SCREEN_4K_MAX_KBPS)
          return this.mediaError(
            a.userId,
            "too_fast",
            `Screen shares are capped at ${SCREEN_4K_MAX_KBPS} kbps, so 4K60 is quality-limited.`,
            d.trackName,
          );
        if (d.maxKbps > SCREEN_MAX_KBPS && !d.confirm4k)
          return this.mediaError(
            a.userId,
            "needs_confirm4k",
            "Confirm the 4K warning to go above 12000 kbps.",
            d.trackName,
          );
      }
    }
    const cur = this.mediaOf(r.session_id);
    const next = new Map(parsed.map((d) => [d.trackName, d]));
    const removed = cur.filter((c) => next.get(c.trackName)?.kind !== c.kind);
    const added = parsed.filter((d) => cur.find((c) => c.trackName === d.trackName)?.kind !== d.kind);
    const changed = parsed.filter((d) => {
      const c = cur.find((x) => x.trackName === d.trackName && x.kind === d.kind);
      return c !== undefined && c.maxKbps !== d.maxKbps;
    });
    if (!removed.length && !added.length && !changed.length) return;
    if (
      added.length &&
      this.h.sql.exec("SELECT 1 FROM voice_strip WHERE user_id = ?1 AND day = ?2", a.userId, today()).toArray().length
    )
      return this.mediaError(
        a.userId,
        "stripped",
        "Your video was switched off for today after viewers reported a much higher bitrate than declared.",
      );
    if (added.some((d) => d.kind === "screen")) {
      const shares = this.h.sql
        .exec(
          "SELECT COUNT(*) AS n FROM voice_media m JOIN voice v ON v.session_id = m.session_id WHERE v.channel_id = ?1 AND m.kind = 'screen' AND m.session_id != ?2",
          r.channel_id,
          r.session_id,
        )
        .one().n as number;
      if (shares >= MAX_SHARES)
        return this.mediaError(
          a.userId,
          "too_many_shares",
          `At most ${MAX_SHARES} screens can be shared in one channel.`,
        );
    }
    this.accrue(r.channel_id); // before any rate changes
    for (const d of removed) this.removeMedia(r.session_id, d.trackName, r.channel_id, "withdrawn");
    for (const d of changed) {
      this.h.sql.exec(
        "UPDATE voice_media SET max_kbps = ?3 WHERE session_id = ?1 AND track_name = ?2",
        r.session_id,
        d.trackName,
        d.maxKbps,
      );
      // Re-rate the pulls running right now. A lower number never lowers a running pull (lowering is no way to hide
      // a stream); the new rate applies to the next watch.
      this.h.sql.exec(
        "UPDATE voice_pull SET kbps = MAX(kbps, ?3) WHERE target_session = ?1 AND track_name = ?2",
        r.session_id,
        d.trackName,
        d.maxKbps,
      );
    }
    for (const d of added)
      this.h.sql.exec(
        "INSERT OR REPLACE INTO voice_media (session_id, track_name, kind, max_kbps) VALUES (?1, ?2, ?3, ?4)",
        r.session_id,
        d.trackName,
        d.kind,
        d.maxKbps,
      );
    this.announce(a.userId);
  }

  /** Validates the descriptor list shape: returns descriptors or an error code (see DESCRIPTOR_ERRORS). */
  private parseDescriptors(raw: unknown): (Descriptor & { confirm4k: boolean })[] | keyof typeof DESCRIPTOR_ERRORS {
    if (!Array.isArray(raw) || raw.length > KINDS.length) return "bad_descriptor";
    const out: (Descriptor & { confirm4k: boolean })[] = [];
    for (const e of raw) {
      if (!isObj(e) || Object.keys(e).some((k) => !["kind", "trackName", "maxKbps", "confirm4k"].includes(k)))
        return "bad_descriptor";
      const { kind, trackName, maxKbps, confirm4k } = e;
      if (typeof kind !== "string" || !KINDS.includes(kind as MediaKind)) return "bad_descriptor";
      if (typeof trackName !== "string" || !TRACK_NAME_RE.test(trackName) || trackName === AUDIO_TRACK)
        return "bad_descriptor";
      if (typeof maxKbps !== "number" || !Number.isInteger(maxKbps) || maxKbps < 8 || maxKbps > 1_000_000)
        return "bad_descriptor";
      if (confirm4k !== undefined && typeof confirm4k !== "boolean") return "bad_descriptor";
      // One descriptor per kind and one per track name: a second descriptor for a name is refused, not merged.
      if (out.some((o) => o.kind === kind || o.trackName === trackName)) return "bad_descriptor";
      out.push({ kind: kind as MediaKind, trackName, maxKbps, confirm4k: confirm4k === true });
    }
    return out;
  }

  /**
   * A viewer measured much more inbound video than declared: charge the pull at the reported rate. Two distinct
   * viewers reporting the same stream closes it for everyone and strips the publisher's video for the rest of the day.
   */
  private onRateReport(userId: string, me: VRow, data: Record<string, unknown>): void {
    const { sessionId, trackName, kbps } = data;
    if (typeof sessionId !== "string" || typeof trackName !== "string" || typeof kbps !== "number") return;
    if (!Number.isInteger(kbps) || kbps < 1 || kbps > 1_000_000) return;
    const pull = this.pullRow(me.session_id, sessionId, trackName);
    const d = this.mediaRow(sessionId, trackName);
    if (!pull || !d || (d.kind !== "camera" && d.kind !== "screen")) return;
    const now = Date.now();
    // Only a viewer whose pull is really running (bound to an SFU mid) for a few seconds can report.
    if (pull.mid === null || now - pull.since < REPORT_MIN_PULL_AGE_MS) return;
    if (kbps <= d.maxKbps * ANOMALY_FACTOR) return;
    const charged = Math.min(kbps, d.maxKbps * REPORT_MAX_FACTOR);
    this.accrue(me.channel_id);
    this.h.sql.exec(
      "UPDATE voice_pull SET kbps = MAX(kbps, ?4) WHERE viewer_session = ?1 AND target_session = ?2 AND track_name = ?3",
      me.session_id,
      sessionId,
      trackName,
      charged,
    );
    this.h.sql.exec(
      "INSERT OR REPLACE INTO voice_report (target_session, track_name, reporter, kbps, at) VALUES (?1, ?2, ?3, ?4, ?5)",
      sessionId,
      trackName,
      userId,
      charged,
      now,
    );
    // Framing guard: count distinct reporters that are fresh AND still hold a running pull of this track, and
    // require them to be a strict majority of everyone watching it (colluding accounts cannot outvote honest viewers).
    const watchers = new Set(
      (
        this.h.sql
          .exec(
            "SELECT viewer_session FROM voice_pull WHERE target_session = ?1 AND track_name = ?2 AND mid IS NOT NULL",
            sessionId,
            trackName,
          )
          .toArray() as unknown as { viewer_session: string }[]
      ).map((x) => x.viewer_session),
    );
    const sessionOf = new Map(this.rows().map((v) => [v.user_id, v.session_id]));
    const reporters = new Set(
      (
        this.h.sql
          .exec(
            "SELECT reporter FROM voice_report WHERE target_session = ?1 AND track_name = ?2 AND at > ?3",
            sessionId,
            trackName,
            now - REPORT_TTL_MS,
          )
          .toArray() as unknown as { reporter: string }[]
      )
        .filter((x) => watchers.has(sessionOf.get(x.reporter) ?? ""))
        .map((x) => x.reporter),
    );
    if (reporters.size < REPORTERS_TO_CLOSE || reporters.size * 2 <= watchers.size) return;
    const pub = this.rows().find((v) => v.session_id === sessionId);
    if (!pub) return;
    for (const m of this.mediaOf(sessionId)) this.removeMedia(sessionId, m.trackName, pub.channel_id, "anomaly");
    this.h.sql.exec("INSERT OR REPLACE INTO voice_strip (user_id, day) VALUES (?1, ?2)", pub.user_id, today());
    this.mediaError(
      pub.user_id,
      "stripped",
      "Your video was switched off for today: viewers measured far more than you declared.",
    );
    this.announce(pub.user_id);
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
      let lost = false;
      for (const d of this.mediaOf(r.session_id)) {
        if (can(perms, d.kind === "camera" ? P.video : P.stream)) continue;
        this.removeMedia(r.session_id, d.trackName, r.channel_id, "permission");
        this.mediaError(r.user_id, "no_permission", "You don't have permission to do that.", d.trackName);
        lost = true;
      }
      if (lost) this.announce(r.user_id);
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
    const video = this.h.sql.exec("SELECT 1 FROM voice_pull WHERE kbps > 0 LIMIT 1").toArray().length > 0;
    const tick = Date.now() + (video ? VIDEO_TICK_MS : TICK_MS);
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

  /** Alarm tick: drop ghosts, accrue egress, close video at 80 % of the day cap and end calls at 100 %. */
  async tick(): Promise<void> {
    this.h.sql.exec("DELETE FROM voice_mod WHERE until <= ?1", Date.now());
    this.h.sql.exec("DELETE FROM voice_strip WHERE day != ?1", today());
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
    // A reservation the SFU never answered (timeout, lost response) has no mid, so no unwatch can ever end it: it would
    // be charged and keep the 60 s alarm running until the viewer leaves. Release it after UNBOUND_PULL_MS.
    const stale = this.h.sql
      .exec("SELECT * FROM voice_pull WHERE mid IS NULL AND since < ?1", now - UNBOUND_PULL_MS)
      .toArray() as unknown as PullRow[];
    if (stale.length) {
      for (const c of new Set(stale.map((p) => p.channel_id))) this.accrue(c, now);
      this.dropPulls(stale, undefined, false);
    }
    for (const c of new Set(this.rows().map((r) => r.channel_id))) this.accrue(c, now);
    // Flush FIRST and wait: the budget read must include what was just accrued, or the check lags a whole tick.
    await this.h.flushNow();
    const { fraction } = await this.h.budget(true);
    this.noteLevel(egressLevel(fraction));
    if (fraction >= 1) for (const r of this.rows()) this.leave(r.user_id, "limit");
    // The video budget ends at CRITICAL_AT: close every running pull; voice keeps going to 100 %.
    else if (fraction >= CRITICAL_AT) this.closeAllVideo("limit");
  }
}
