import { AUDIT_ACTIONS, AUDIT_CRITICAL, AUDIT_LIMITS, AUDIT_META_KEYS, type AuditAction } from "../shared/moderation";
import type { AuditEntry, AuditPage } from "../shared/types/moderation";
import { metaGet } from "./guild-structure";
import { marks, sql as q } from "./sql";

/**
 * The Guild's audit log (Phase 8a). Metadata only: actor, action, target id, a small fixed-shape `meta`.
 * One INSERT per action, inside the same Durable Object call as the action itself (no extra request).
 * Growth is bounded: hard cap of `rows`, pruned in batches once the table passes `pruneAt` (never per insert),
 * plus `auditRetentionDays` applied in that same batch (no alarm, no cron). Pruning removes the oldest rows of
 * ordinary actions first; bans, role and owner changes and the like (AUDIT_CRITICAL) only age out past `criticalRows`.
 */
export type AuditMeta = Record<string, string | number | undefined>;

export class AuditLog {
  /** Row count kept in memory (read once per wake) so an insert never scans the table. */
  private count: number | null = null;
  /** Prune once the row count passes this; raised while critical rows alone keep the table over the soft cap. */
  private threshold: number = AUDIT_LIMITS.pruneAt;

  constructor(private readonly sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
      target TEXT, meta TEXT NOT NULL DEFAULT '{}'
    )`);
  }

  /** Validates and serialises `meta`. Unknown keys and non-scalar values throw; an oversized reason is shortened. */
  static meta(action: AuditAction, meta: AuditMeta = {}): string {
    const allowed = AUDIT_META_KEYS[action];
    if (!allowed) throw new RangeError(`Unknown audit action ${String(action)}`);
    const clean: AuditMeta = {};
    for (const [k, v] of Object.entries(meta)) {
      if (v === undefined) continue;
      if (!allowed.includes(k)) throw new RangeError(`Audit meta key "${k}" is not allowed for ${action}`);
      if (typeof v !== "string" && typeof v !== "number") throw new RangeError("Audit meta values are scalars");
      clean[k] = v;
    }
    let text = JSON.stringify(clean);
    // A reason is free text typed by a moderator: shrink it to fit instead of failing the action it describes.
    while (text.length > AUDIT_LIMITS.metaBytes && typeof clean.reason === "string" && clean.reason.length > 0) {
      clean.reason = clean.reason.slice(0, Math.max(0, clean.reason.length - 10));
      if (!clean.reason) delete clean.reason;
      text = JSON.stringify(clean);
    }
    if (new TextEncoder().encode(text).length > AUDIT_LIMITS.metaBytes)
      throw new RangeError("Audit meta is larger than 200 bytes");
    return text;
  }

  record(actor: string, action: AuditAction, target: string | null, meta: AuditMeta = {}): void {
    const text = AuditLog.meta(action, meta);
    this.sql.exec(
      "INSERT INTO audit (at, actor, action, target, meta) VALUES (?1, ?2, ?3, ?4, ?5)",
      Date.now(),
      actor,
      action,
      target,
      text,
    );
    this.count = this.count === null ? this.countRows() : this.count + 1;
    if (this.count > this.threshold) this.prune();
  }

  private countRows(): number {
    return this.sql.exec("SELECT COUNT(*) AS n FROM audit").one().n as number;
  }

  /** Batch prune: everything over the hard cap (at least a batch), plus up to one batch past retention. */
  private prune(): void {
    const over = Math.max(AUDIT_LIMITS.pruneBatch, (this.count ?? 0) - AUDIT_LIMITS.rows);
    const critical = [...AUDIT_CRITICAL];
    this.sql.exec(
      q`DELETE FROM audit WHERE id IN (SELECT id FROM audit WHERE action NOT IN (${marks(critical.length, 2)}) ORDER BY id LIMIT ?1)`,
      over,
      ...critical,
    );
    const days = this.retentionDays();
    this.sql.exec(
      "DELETE FROM audit WHERE id IN (SELECT id FROM audit WHERE at < ?1 ORDER BY id LIMIT ?2)",
      Date.now() - days * 86_400_000,
      AUDIT_LIMITS.pruneBatch,
    );
    this.count = this.countRows();
    if (this.count > AUDIT_LIMITS.criticalRows)
      this.sql.exec(
        "DELETE FROM audit WHERE id IN (SELECT id FROM audit ORDER BY id LIMIT ?1)",
        this.count - AUDIT_LIMITS.criticalRows + AUDIT_LIMITS.pruneBatch,
      );
    this.count = this.countRows();
    // Still over the soft cap means the rest are critical rows: wait for a batch more before scanning again.
    this.threshold = this.count > AUDIT_LIMITS.rows ? this.count + AUDIT_LIMITS.pruneBatch : AUDIT_LIMITS.pruneAt;
  }

  retentionDays(): number {
    const n = Number(metaGet(this.sql, "audit_retention_days"));
    return Number.isInteger(n) && n >= AUDIT_LIMITS.retentionMin && n <= AUDIT_LIMITS.retentionMax
      ? n
      : AUDIT_LIMITS.retentionDefault;
  }

  /** One page, newest first. At most `AUDIT_LIMITS.page` rows are read. */
  page(opts: { before?: number | null; limit?: number; actor?: string | null; action?: string | null }): AuditPage {
    const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? AUDIT_LIMITS.page)), AUDIT_LIMITS.page);
    if (opts.action && !(AUDIT_ACTIONS as readonly string[]).includes(opts.action)) return { entries: [], next: null };
    const action = opts.action ?? null;
    const rows = this.sql
      .exec(
        `SELECT id, at, actor, action, target, meta FROM audit
          WHERE (?1 IS NULL OR id < ?1) AND (?2 IS NULL OR actor = ?2) AND (?3 IS NULL OR action = ?3)
          ORDER BY id DESC LIMIT ?4`,
        opts.before ?? null,
        opts.actor ?? null,
        action,
        limit + 1,
      )
      .toArray();
    const entries: AuditEntry[] = rows.slice(0, limit).map((r) => ({
      id: r.id as number,
      at: r.at as number,
      actor: r.actor as string,
      action: r.action as AuditAction,
      target: (r.target as string | null) ?? null,
      meta: JSON.parse(r.meta as string) as Record<string, string | number>,
    }));
    return { entries, next: rows.length > limit ? entries[entries.length - 1].id : null };
  }
}
