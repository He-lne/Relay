/**
 * Phase 8 moderation constants shared by the Guild Durable Object, the Worker routes, the client and the tests.
 * Audit rows are metadata only: actor, action, target id and a small fixed-shape `meta`. Never content, never keys.
 */

/** Every audit action. Server, client and tests all use these names. */
export const AUDIT_ACTIONS = [
  "member.kick",
  "member.ban",
  "member.unban",
  "member.timeout",
  "member.untimeout",
  "message.delete",
  "message.bulk_delete",
  "report.handle",
  "role.update",
  "role.delete",
  "override.set",
  "automod.update",
  "automod.timeout",
  "invite.create",
  "invite.revoke",
  "invite.revoke_all",
  "invites.pause",
  "channel.slowmode",
  "server.setting",
  "webhook.create",
  "webhook.rotate",
  "webhook.delete",
  "bot.create",
  "bot.rotate",
  "bot.delete",
  "channel.plain",
  // Added after the Phase 8 review: actions that were missing from the log.
  "role.create",
  "role.assign",
  "owner.set",
  "channel.create",
  "channel.delete",
  "message.pin",
  "message.unpin",
  "member.nickname",
  /** A member's webhooks and bots were revoked because they left, were kicked or banned. */
  "integrations.revoke",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** The only keys `meta` may carry, per action. Anything else is rejected before the row is written. */
export const AUDIT_META_KEYS: Record<AuditAction, readonly string[]> = {
  "member.kick": ["reason"],
  "member.ban": ["reason", "purged"],
  "member.unban": [],
  "member.timeout": ["minutes", "until", "reason"],
  "member.untimeout": [],
  // ch = channel id, mid = message id
  "message.delete": ["ch", "mid", "reason"],
  "message.bulk_delete": ["ch", "count", "reason"],
  "report.handle": ["status", "action", "mid"],
  "role.update": ["role", "perms"],
  "role.delete": ["role"],
  "override.set": ["ch", "kind", "target"],
  // Phase 8f/8g/8j. Rules are never logged, only how many entries there are.
  "automod.update": ["words", "hosts", "rate", "mentions"],
  "automod.timeout": ["rule", "minutes", "until"],
  "invite.create": ["max", "hours"],
  // own = 1 when the creator revoked their own invite; target is the creator
  "invite.revoke": ["own"],
  "invite.revoke_all": ["count"],
  "invites.pause": ["on"],
  "channel.slowmode": ["ch", "secs"],
  "server.setting": ["key", "value"],
  // Phase 8h/8i. Target is the webhook or bot id; names and tokens are never logged. ch = channel id.
  "webhook.create": ["ch"],
  "webhook.rotate": [],
  "webhook.delete": [],
  "bot.create": [],
  "bot.rotate": [],
  "bot.delete": [],
  "channel.plain": ["ch", "on"],
  "role.create": ["role", "perms"],
  // add = 1 when the role was given, 0 when taken away; target is the member
  "role.assign": ["role", "add"],
  "owner.set": [],
  "channel.create": ["ch"],
  "channel.delete": ["ch"],
  "message.pin": ["ch", "mid"],
  "message.unpin": ["ch", "mid"],
  // The nickname text is never logged. Target is the member whose nickname a moderator changed.
  "member.nickname": [],
  "integrations.revoke": ["webhooks", "bots"],
};

/**
 * Actions the log keeps longest: when the table is over its cap the oldest of everything else goes first, so a flood
 * of cheap rows can never push out who banned, promoted or deleted what. These only age out past `criticalRows`.
 */
export const AUDIT_CRITICAL: readonly AuditAction[] = [
  "member.kick",
  "member.ban",
  "member.unban",
  "role.create",
  "role.update",
  "role.delete",
  "role.assign",
  "owner.set",
  "channel.delete",
  "server.setting",
  "integrations.revoke",
];

export const AUDIT_LIMITS = {
  /** Largest JSON `meta` (bytes). */
  metaBytes: 200,
  /** Longest reason text typed by a moderator (kick, ban, timeout, delete). */
  reason: 120,
  /** Hard row cap per guild; pruned in batches once the table passes `pruneAt`. */
  rows: 2000,
  /** Hard cap including critical rows (see AUDIT_CRITICAL); only reached if every row is critical. */
  criticalRows: 4000,
  pruneAt: 2200,
  pruneBatch: 200,
  page: 50,
  retentionDefault: 90,
  retentionMin: 30,
  retentionMax: 365,
} as const;

export const MOD_LIMITS = {
  /** Timeout length in minutes (1 minute to 28 days). */
  timeoutMinMinutes: 1,
  timeoutMaxMinutes: 40320,
  /** Ban purge choices in hours, and the most messages one purge call deletes. */
  purgeHours: [0, 1, 24] as readonly number[],
  purgeMaxMessages: 200,
  purgeBatch: 50,
  bulkDeleteMax: 25,
  bulkDeletePerWindow: 3,
  bulkDeleteWindowMs: 10 * 60_000,
  reportOpenMax: 100,
  reportPerHour: 10,
  /** Open (unhandled) reports one person may have at a time, so a few throwaway accounts cannot fill the queue. */
  reportOpenPerReporter: 5,
  /** Kick, ban, timeout and lift actions per moderator per window (in memory): bounds audit and D1 write churn. */
  actionsPerWindow: 30,
  actionWindowMs: 60_000,
  reportNote: 200,
  /** Largest ciphertext a report snapshot may hold: the send cap (the plan's 8 KB figure was below it). */
  reportSnapshotChars: 32_100,
  reportClosedKeepMs: 30 * 86_400_000,
  reportCleanupBatch: 20,
} as const;

export const INVITE_LIMITS = {
  /** Live invites one member may hold at a time. */
  perMember: 10,
  perGuild: 50,
} as const;

/** Bans listed per page (GET /bans pages with a cursor). */
export const BAN_PAGE = 100;

export const NOTIFY_LEVELS = ["all", "mentions", "nothing"] as const;
export type NotifyLevel = (typeof NOTIFY_LEVELS)[number];

export const REPORT_REASONS = [
  "spam",
  "harassment",
  "hate",
  "nsfw",
  "violence",
  "self_harm",
  "illegal",
  "impersonation",
  "other",
  /** Reserved for the moderator client's advisory automod (step 8f). Only holders of manageMessages may file it. */
  "automod",
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const REPORT_STATUSES = ["open", "resolved", "dismissed"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
/** What the moderator's client did about it (informational: the client calls the audited endpoints itself). */
export const REPORT_ACTIONS = ["none", "deleted", "timeout", "kick", "ban", "warned"] as const;
export type ReportAction = (typeof REPORT_ACTIONS)[number];

/** Strips control characters and surrounding space; the result is at most `AUDIT_LIMITS.reason` characters. */
export function cleanReason(v: string | undefined | null): string | undefined {
  if (!v) return undefined;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();
  return t ? t.slice(0, AUDIT_LIMITS.reason) : undefined;
}
