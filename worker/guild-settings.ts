import { AUDIT_LIMITS, NOTIFY_LEVELS, type AuditAction, type NotifyLevel } from "../shared/moderation";
import type { ServerSettings } from "../shared/types/guilds";
import type { AuditLog, AuditMeta } from "./guild-audit";
import { fail, metaGet } from "./guild-structure";
import type { PermissionName } from "../shared/permissions";

/**
 * Server-wide settings kept in the Guild's `meta` table (one row each, written only when a manager edits them) and
 * the audit hooks for the invite actions that happen in D1 (Phase 8g/8j). Plain functions over the DO's sql handle.
 */
export interface SettingsHost {
  sql: SqlStorage;
  audit: AuditLog;
  authorize(actor: string, need: PermissionName, target?: string): void;
  broadcastAll(event: object): void;
}

export function serverSettings(sql: SqlStorage): ServerSettings {
  const level = metaGet(sql, "default_notify");
  const days = Number(metaGet(sql, "audit_retention_days"));
  return {
    defaultNotifyLevel: (NOTIFY_LEVELS as readonly string[]).includes(level ?? "") ? (level as NotifyLevel) : "all",
    auditRetentionDays:
      Number.isInteger(days) && days >= AUDIT_LIMITS.retentionMin && days <= AUDIT_LIMITS.retentionMax
        ? days
        : AUDIT_LIMITS.retentionDefault,
  };
}

/** Needs manageServer. Only keys that changed are written (and audited). */
export function setServerSettings(
  h: SettingsHost,
  actor: string,
  patch: { defaultNotifyLevel?: NotifyLevel; auditRetentionDays?: number },
): ServerSettings {
  h.authorize(actor, "manageServer");
  const now = serverSettings(h.sql);
  if (patch.defaultNotifyLevel !== undefined) {
    if (!NOTIFY_LEVELS.includes(patch.defaultNotifyLevel)) fail(400, "Unknown notification level.");
    if (patch.defaultNotifyLevel !== now.defaultNotifyLevel) {
      h.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('default_notify', ?1)", patch.defaultNotifyLevel);
      h.audit.record(actor, "server.setting", null, { key: "defaultNotifyLevel", value: patch.defaultNotifyLevel });
    }
  }
  if (patch.auditRetentionDays !== undefined) {
    const d = patch.auditRetentionDays;
    if (!Number.isInteger(d) || d < AUDIT_LIMITS.retentionMin || d > AUDIT_LIMITS.retentionMax)
      fail(400, `Keep the audit log ${AUDIT_LIMITS.retentionMin} to ${AUDIT_LIMITS.retentionMax} days.`);
    if (d !== now.auditRetentionDays) {
      h.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('audit_retention_days', ?1)", String(d));
      h.audit.record(actor, "server.setting", null, { key: "auditRetentionDays", value: d });
    }
  }
  const out = serverSettings(h.sql);
  h.broadcastAll({ type: "structure" });
  return out;
}

const INVITE_ACTIONS: readonly AuditAction[] = ["invite.create", "invite.revoke", "invite.revoke_all", "invites.pause"];

/** The Worker changed invites in D1 (after its own permission checks); this adds the audit row. One DO call. */
export function recordInvite(
  h: SettingsHost,
  actor: string,
  action: AuditAction,
  target: string | null,
  meta: AuditMeta,
): void {
  if (!INVITE_ACTIONS.includes(action)) fail(400, "Unknown action.");
  h.audit.record(actor, action, target, meta);
}
