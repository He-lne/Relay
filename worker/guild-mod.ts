import { AUTOMOD_LIMITS } from "../shared/automod";
import {
  cleanReason,
  MOD_LIMITS,
  REPORT_REASONS,
  REPORT_STATUSES,
  type ReportAction,
  type ReportReason,
  type ReportStatus,
} from "../shared/moderation";
import { can, compute, P, type MemberContext, type PermissionName } from "../shared/permissions";
import type { Report } from "../shared/types/moderation";
import type { AuditLog } from "./guild-audit";
import { channelPerms, fail, isMember, memberContext, serverPerms, timeoutOf } from "./guild-structure";
import { marks, sql as q } from "./sql";

/**
 * Phase 8 server moderation that runs inside the Guild Durable Object: timeouts, kick, ban + purge, message
 * removal, reports and the key-rotation bookkeeping. The Guild passes a `ModHost` (its sql handle and a few
 * private helpers) so `guild.ts` only needs thin delegating methods.
 */
export interface ModHost {
  sql: SqlStorage;
  audit: AuditLog;
  state: ModState;
  member(userId: string): MemberContext;
  viewChannel(userId: string, channelId: string): number;
  authorize(actor: string, need: PermissionName, target?: string): void;
  take(userId: string): void;
  /** `by` is who caused it (the moderator, or the person themselves when they leave). */
  removeMember(userId: string, by?: string): void;
  recheckVoice(): void;
  broadcastAll(event: object): void;
  broadcastTo(channelId: string, event: object): void;
  sendTo(userId: string, event: object): void;
  /** Sends to every open socket whose owner passes `pred`. */
  sendWhere(pred: (userId: string) => boolean, event: object): void;
}

/** In-memory counters (lost on hibernation, which only loosens a rate limit and never writes). */
export class ModState {
  bulk = new Map<string, number[]>();
  /** Recent kick/ban/timeout actions per moderator. */
  acts = new Map<string, number[]>();
}

/** At most `actionsPerWindow` kick/ban/timeout/lift actions per moderator per window: a loop cannot flood the audit log or D1. */
function limitActions(h: ModHost, actor: string): void {
  const now = Date.now();
  const recent = (h.state.acts.get(actor) ?? []).filter((t) => now - t < MOD_LIMITS.actionWindowMs);
  if (recent.length >= MOD_LIMITS.actionsPerWindow) fail(429, "Too many moderation actions. Try again in a minute.");
  recent.push(now);
  if (h.state.acts.size > 500) h.state.acts.clear();
  h.state.acts.set(actor, recent);
}

const intIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

// ---------- Timeouts ----------

/** Time out a member. Needs `timeout`, a strictly lower rank, and never reaches the owner or an admin. */
export function timeoutMember(
  h: ModHost,
  actor: string,
  target: string,
  minutes: number,
  reason?: string,
): { userId: string; until: number } {
  if (!intIn(minutes, MOD_LIMITS.timeoutMinMinutes, MOD_LIMITS.timeoutMaxMinutes))
    fail(400, "A timeout lasts 1 minute to 28 days.");
  if (target === actor) fail(400, "You can't time yourself out.");
  h.authorize(actor, "timeout", target);
  if (can(compute(memberContext(h.sql, target), []), P.admin)) fail(403, "Administrators can't be timed out.");
  limitActions(h, actor);
  h.take(actor);
  const until = Date.now() + minutes * 60_000;
  h.sql.exec("UPDATE members SET timeout_until = ?2 WHERE user_id = ?1", target, until);
  h.audit.record(actor, "member.timeout", target, { minutes, until, reason: cleanReason(reason) });
  h.recheckVoice();
  h.broadcastAll({ type: "member-timeout", userId: target, until });
  return { userId: target, until };
}

export function liftTimeout(h: ModHost, actor: string, target: string): { userId: string } {
  h.authorize(actor, "timeout", target);
  const until = timeoutOf(h.sql, target);
  if (typeof until === "number") {
    limitActions(h, actor);
    h.sql.exec("UPDATE members SET timeout_until = NULL WHERE user_id = ?1", target);
    h.audit.record(actor, "member.untimeout", target);
    h.broadcastAll({ type: "member-timeout", userId: target, until: null });
  }
  return { userId: target };
}

// ---------- Kick and ban ----------

/** Kick: permission + outrank, the member is removed, the audit row records why. The Worker drops the D1 rows. */
export function kickMember(h: ModHost, actor: string, target: string, reason?: string): { rotationNeeded: true } {
  h.authorize(actor, "kick", target);
  limitActions(h, actor);
  h.removeMember(target, actor);
  h.audit.record(actor, "member.kick", target, { reason: cleanReason(reason) });
  return { rotationNeeded: true };
}

/** The Worker's pre-flight for a kick: permission and rank, nothing changes. */
export function checkKick(h: ModHost, actor: string, target: string): void {
  h.authorize(actor, "kick", target);
}

/** May this actor ban this id? Non-members can be banned in advance; members must be outranked. */
export function checkBan(h: ModHost, actor: string, target: string, count = true): void {
  if (target === actor) fail(400, "You can't ban yourself.");
  if (isMember(h.sql, target)) h.authorize(actor, "ban", target);
  else h.authorize(actor, "ban");
  if (count) limitActions(h, actor);
}

/**
 * Ban: remove the member (if any), optionally delete their recent messages (at most 200 rows per call, one
 * statement per table per batch of 50), record the audit row. Safe to repeat: a second call purges more. A repeat that
 * removed no member and purged nothing (`repeat` = the id was already banned) writes no audit row.
 */
export function banMember(
  h: ModHost,
  actor: string,
  target: string,
  reason: string | undefined,
  purgeHours: number,
  repeat = false,
): { rotationNeeded: true; purged: number; morePurge: boolean } {
  if (!MOD_LIMITS.purgeHours.includes(purgeHours)) fail(400, "Purge 0, 1 or 24 hours.");
  checkBan(h, actor, target, false); // the Worker's pre-flight call already counted this action
  const wasMember = isMember(h.sql, target);
  if (wasMember) h.removeMember(target, actor);
  let purged = 0;
  let morePurge = false;
  if (purgeHours > 0) {
    const rows = h.sql
      .exec(
        `SELECT id, channel_id FROM messages
          WHERE author = (SELECT idx FROM authors WHERE user_id = ?1) AND created_at >= ?2
          ORDER BY id DESC LIMIT ?3`,
        target,
        Date.now() - purgeHours * 3_600_000,
        MOD_LIMITS.purgeMaxMessages + 1,
      )
      .toArray();
    morePurge = rows.length > MOD_LIMITS.purgeMaxMessages;
    const doomed = rows.slice(0, MOD_LIMITS.purgeMaxMessages).map((r) => ({
      id: r.id as number,
      channelId: r.channel_id as string,
    }));
    purged = deleteMessages(h, doomed);
  }
  if (!repeat || wasMember || purged > 0)
    h.audit.record(actor, "member.ban", target, { reason: cleanReason(reason), purged });
  return { rotationNeeded: true, purged, morePurge };
}

export function recordUnban(h: ModHost, actor: string, target: string): void {
  h.authorize(actor, "ban");
  h.audit.record(actor, "member.unban", target);
}

// ---------- Message removal ----------

/**
 * Deletes messages and everything hanging off them in batches of 50 (one statement per table per batch), then
 * sends one `bulk-delete` frame per channel. Returns how many messages existed.
 */
export function deleteMessages(h: ModHost, items: { id: number; channelId: string }[]): number {
  const byChannel = new Map<string, number[]>();
  const unpinned: { channelId: string; id: number }[] = [];
  for (let i = 0; i < items.length; i += MOD_LIMITS.purgeBatch) {
    const batch = items.slice(i, i + MOD_LIMITS.purgeBatch);
    const ids = batch.map((b) => b.id);
    const pinned = h.sql
      .exec(q`SELECT channel_id, message_id FROM pins WHERE message_id IN (${marks(ids.length)})`, ...ids)
      .toArray();
    for (const p of pinned) unpinned.push({ channelId: p.channel_id as string, id: p.message_id as number });
    h.sql.exec(q`DELETE FROM messages WHERE id IN (${marks(ids.length)})`, ...ids);
    h.sql.exec(q`DELETE FROM reactions WHERE message_id IN (${marks(ids.length)})`, ...ids);
    h.sql.exec(q`DELETE FROM mentions WHERE message_id IN (${marks(ids.length)})`, ...ids);
    if (pinned.length) h.sql.exec(q`DELETE FROM pins WHERE message_id IN (${marks(ids.length)})`, ...ids);
    for (const b of batch) byChannel.set(b.channelId, [...(byChannel.get(b.channelId) ?? []), b.id]);
  }
  const deleted = items.length;
  for (const p of unpinned)
    h.broadcastTo(p.channelId, { type: "pins", channelId: p.channelId, messageId: p.id, pinned: false });
  for (const [channelId, ids] of byChannel) h.broadcastTo(channelId, { type: "bulk-delete", channelId, ids });
  return deleted;
}

/** After a moderator (not the author) removed one message: audit row and a one-line notice to the author. */
export function noteModDelete(
  h: ModHost,
  actor: string,
  authorId: string,
  channelId: string,
  id: number,
  reason?: string,
): void {
  if (authorId === actor) return;
  const why = cleanReason(reason);
  h.audit.record(actor, "message.delete", authorId, { ch: channelId, mid: id, reason: why });
  h.sendTo(authorId, { type: "message-removed", channelId, id, reason: why ?? null });
}

/** Bulk delete: needs manageMessages in the channel, at most 25 ids, 3 calls per 10 minutes per moderator. */
export function bulkDelete(
  h: ModHost,
  actor: string,
  channelId: string,
  ids: number[],
  reason?: string,
): { deleted: number } {
  const perms = h.viewChannel(actor, channelId);
  if (!can(perms, P.manageMessages)) fail(403, "You don't have permission to delete messages.");
  const unique = [...new Set(ids)];
  if (
    !unique.length ||
    unique.length > MOD_LIMITS.bulkDeleteMax ||
    !unique.every((n) => intIn(n, 1, Number.MAX_SAFE_INTEGER))
  )
    fail(400, `Delete 1 to ${MOD_LIMITS.bulkDeleteMax} messages at a time.`);
  const now = Date.now();
  const recent = (h.state.bulk.get(actor) ?? []).filter((t) => now - t < MOD_LIMITS.bulkDeleteWindowMs);
  if (recent.length >= MOD_LIMITS.bulkDeletePerWindow) fail(429, "Too many bulk deletes. Try again in a few minutes.");
  recent.push(now);
  h.state.bulk.set(actor, recent);
  const found = h.sql
    .exec(q`SELECT id FROM messages WHERE channel_id = ?1 AND id IN (${marks(unique.length, 2)})`, channelId, ...unique)
    .toArray()
    .map((r) => ({ id: r.id as number, channelId }));
  const deleted = found.length ? deleteMessages(h, found) : 0;
  if (deleted)
    h.audit.record(actor, "message.bulk_delete", null, { ch: channelId, count: deleted, reason: cleanReason(reason) });
  return { deleted };
}

// ---------- Reports ----------

export function ensureReports(sql: SqlStorage): void {
  sql.exec(`
  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY, channel_id TEXT NOT NULL, message_id INTEGER NOT NULL,
    reporter TEXT NOT NULL, author TEXT NOT NULL, reason TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
    snap_body TEXT NOT NULL, snap_epoch INTEGER NOT NULL, snap_client TEXT NOT NULL, snap_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', handled_by TEXT, at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS reports_once ON reports(reporter, message_id);
  CREATE INDEX IF NOT EXISTS reports_status ON reports(status, id);
  CREATE INDEX IF NOT EXISTS reports_reason_at ON reports(reason, at);
  CREATE INDEX IF NOT EXISTS reports_status_at ON reports(status, at);
  `);
}

const openCount = (h: ModHost): number =>
  h.sql.exec("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'").one().n as number;

/** Moderators learn the open count over the socket (no polling). */
function notifyReports(h: ModHost): void {
  const count = openCount(h);
  h.sendWhere((u) => can(serverPerms(h.sql, u), P.manageMessages), { type: "reports-open", count });
}

/**
 * File a report. The Guild copies the stored ciphertext row, so the evidence survives edit and delete and nothing
 * the reporter types is trusted. The server never reads the message.
 */
export function createReport(
  h: ModHost,
  reporter: string,
  channelId: string,
  messageId: number,
  input: { reason: ReportReason; note?: string },
): { id: number } {
  const perms = h.viewChannel(reporter, channelId);
  if (!REPORT_REASONS.includes(input.reason)) fail(400, "Unknown report reason.");
  if (input.reason === "automod" && !can(perms, P.manageMessages)) fail(403, "You don't have permission to do that.");
  const note = (input.note ?? "").trim();
  if (note.length > MOD_LIMITS.reportNote) fail(400, `A note is at most ${MOD_LIMITS.reportNote} characters.`);
  h.take(reporter);
  const row = h.sql
    .exec(
      "SELECT m.id, m.body, m.epoch, m.client_id, m.created_at, a.user_id AS author_id FROM messages m JOIN authors a ON a.idx = m.author WHERE m.id = ?1 AND m.channel_id = ?2",
      messageId,
      channelId,
    )
    .toArray()[0];
  if (!row) fail(404, "Not found.");
  if (row.author_id === reporter) fail(400, "You can't report your own message.");
  if ((row.body as string).length > MOD_LIMITS.reportSnapshotChars) fail(413, "That message is too large to report.");
  if (h.sql.exec("SELECT 1 FROM reports WHERE reporter = ?1 AND message_id = ?2", reporter, messageId).toArray().length)
    fail(409, "You already reported this message.");
  const now = Date.now();
  const hour = h.sql
    .exec("SELECT COUNT(*) AS n FROM reports WHERE reporter = ?1 AND at > ?2", reporter, now - 3_600_000)
    .one().n as number;
  if (hour >= MOD_LIMITS.reportPerHour) fail(429, "You've sent too many reports this hour. Try again later.");
  if (input.reason === "automod") {
    // Auto-reports from moderators' clients: one per message, and a per-server hourly cap (no write amplification).
    if (h.sql.exec("SELECT 1 FROM reports WHERE message_id = ?1 AND reason = 'automod'", messageId).toArray().length)
      fail(409, "This message was already reported by automod.");
    const auto = h.sql
      .exec("SELECT COUNT(*) AS n FROM reports WHERE reason = 'automod' AND at > ?1", now - 3_600_000)
      .one().n as number;
    if (auto >= AUTOMOD_LIMITS.autoReportPerHour) fail(429, "Automod has filed enough reports this hour.");
  }
  // (Moderators' automod filings have their own hourly cap above.)
  const mine = h.sql.exec("SELECT COUNT(*) AS n FROM reports WHERE reporter = ?1 AND status = 'open'", reporter).one()
    .n as number;
  if (input.reason !== "automod" && mine >= MOD_LIMITS.reportOpenPerReporter)
    fail(429, "You have too many open reports. Wait for a moderator to look at them.");
  if (openCount(h) >= MOD_LIMITS.reportOpenMax)
    fail(429, "This server has too many open reports. Moderators need to clear some before more can be filed.");
  const id = h.sql
    .exec(
      `INSERT INTO reports (channel_id, message_id, reporter, author, reason, note, snap_body, snap_epoch, snap_client, snap_at, at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) RETURNING id`,
      channelId,
      messageId,
      reporter,
      row.author_id,
      input.reason,
      note,
      row.body,
      row.epoch,
      row.client_id,
      row.created_at,
      now,
    )
    .one().id as number;
  // Closed reports past 30 days go in the same write burst, a bounded batch at a time.
  h.sql.exec(
    "DELETE FROM reports WHERE id IN (SELECT id FROM reports WHERE status IN ('resolved', 'dismissed') AND at < ?1 LIMIT ?2)",
    now - MOD_LIMITS.reportClosedKeepMs,
    MOD_LIMITS.reportCleanupBatch,
  );
  notifyReports(h);
  return { id };
}

function toReport(r: Record<string, SqlStorageValue>): Report {
  return {
    id: r.id as number,
    channelId: r.channel_id as string,
    messageId: r.message_id as number,
    reporter: r.reporter as string,
    author: r.author as string,
    reason: r.reason as ReportReason,
    note: r.note as string,
    snapshot: {
      body: r.snap_body as string,
      epoch: r.snap_epoch as number,
      clientId: r.snap_client as string,
      createdAt: r.snap_at as number,
    },
    status: r.status as ReportStatus,
    handledBy: (r.handled_by as string | null) ?? null,
    at: r.at as number,
  };
}

/** Needs manageMessages. Only reports from channels the moderator can see are returned (they must decrypt them). */
export function listReports(
  h: ModHost,
  actor: string,
  status: ReportStatus | "all",
  before: number | null,
  limit: number,
): { reports: Report[]; open: number; next: number | null } {
  h.authorize(actor, "manageMessages");
  const n = Math.min(Math.max(1, Math.floor(limit) || 50), 50);
  const rows = h.sql
    .exec(
      q`SELECT id, channel_id, message_id, reporter, author, reason, note, snap_body, snap_epoch, snap_client, snap_at, status, handled_by, at
          FROM reports WHERE (?1 = 'all' OR status = ?1) AND (?2 IS NULL OR id < ?2) ORDER BY id DESC LIMIT ?3`,
      status,
      before,
      n * 4 + 1,
    )
    .toArray();
  const visible = rows.filter((r) => can(channelPerms(h.sql, actor, r.channel_id as string), P.view));
  const page = visible.slice(0, n);
  const more = visible.length > n || rows.length > n * 4;
  return {
    reports: page.map(toReport),
    open: openCount(h),
    next: more && page.length ? (page[page.length - 1].id as number) : null,
  };
}

export function handleReport(
  h: ModHost,
  actor: string,
  id: number,
  status: ReportStatus,
  action?: ReportAction,
): { ok: true; open: number } {
  h.authorize(actor, "manageMessages");
  if (status === "open" || !REPORT_STATUSES.includes(status)) fail(400, "Resolve or dismiss a report.");
  const r = h.sql
    .exec("SELECT channel_id, author, message_id, status, handled_by FROM reports WHERE id = ?1", id)
    .toArray()[0];
  if (!r || !can(channelPerms(h.sql, actor, r.channel_id as string), P.view)) fail(404, "Not found.");
  if (r.status !== status || r.handled_by !== actor) {
    h.sql.exec("UPDATE reports SET status = ?2, handled_by = ?3 WHERE id = ?1", id, status, actor);
    h.audit.record(actor, "report.handle", r.author as string, {
      status,
      action: action ?? "none",
      mid: r.message_id as number,
    });
  }
  notifyReports(h);
  return { ok: true, open: openCount(h) };
}

// ---------- Key rotation bookkeeping ----------

/** Flags channels whose viewers shrank: any member may rotate them once (see Guild.rotate). */
export function markRotatePending(sql: SqlStorage, channelIds: Iterable<string>): void {
  const ids = [...channelIds];
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100);
    sql.exec(q`UPDATE channels SET rotate_pending = 1 WHERE id IN (${marks(part.length)})`, ...part);
  }
}

export const KEY_CHECK_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** Every new epoch (channel creation, rotation) carries a public key check: seals for it are refused without it. */
export function setKeyCheck(sql: SqlStorage, channelId: string, epoch: number, check: string | null | undefined): void {
  if (check == null) fail(400, "A key check is required.");
  if (!check || !KEY_CHECK_RE.test(check)) fail(400, "Invalid key check.");
  sql.exec(
    "INSERT OR REPLACE INTO key_checks (channel_id, epoch, check_value) VALUES (?1, ?2, ?3)",
    channelId,
    epoch,
    check,
  );
}

/** The stored public key check of an epoch, if the creator supplied one. */
export function keyCheckOf(sql: SqlStorage, channelId: string, epoch: number): string | null {
  const r = sql
    .exec("SELECT check_value FROM key_checks WHERE channel_id = ?1 AND epoch = ?2", channelId, epoch)
    .toArray()[0];
  return r ? (r.check_value as string) : null;
}

/**
 * A recipient found that the seal sent to them fails the key check. Their seal row is dropped, the uploader is
 * ignored for that recipient and epoch from now on, and viewers get `seal-wanted` so someone who holds the key
 * seals it again. Only your own seal, and only the uploader recorded on it.
 */
export function rejectSeal(h: ModHost, userId: string, channelId: string, epoch: number, uploader: string): void {
  h.viewChannel(userId, channelId);
  h.take(userId);
  const row = h.sql
    .exec(
      "SELECT uploader FROM channel_keys WHERE channel_id = ?1 AND epoch = ?2 AND recipient = ?3",
      channelId,
      epoch,
      userId,
    )
    .toArray()[0];
  if (!row || row.uploader !== uploader) fail(404, "Not found.");
  h.sql.exec(
    "DELETE FROM channel_keys WHERE channel_id = ?1 AND epoch = ?2 AND recipient = ?3",
    channelId,
    epoch,
    userId,
  );
  h.sql.exec(
    "INSERT OR IGNORE INTO seal_rejects (channel_id, epoch, recipient, uploader) VALUES (?1, ?2, ?3, ?4)",
    channelId,
    epoch,
    userId,
    uploader,
  );
  h.broadcastTo(channelId, { type: "seal-wanted", channelId, userId, epoch });
}

export const rejectedUploader = (
  sql: SqlStorage,
  channelId: string,
  epoch: number,
  recipient: string,
  uploader: string,
): boolean =>
  sql
    .exec(
      "SELECT 1 FROM seal_rejects WHERE channel_id = ?1 AND epoch = ?2 AND recipient = ?3 AND uploader = ?4",
      channelId,
      epoch,
      recipient,
      uploader,
    )
    .toArray().length > 0;
