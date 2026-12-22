import {
  can,
  compute,
  P,
  withTimeout,
  type ChannelOverrides,
  type MemberContext,
  type Role,
} from "../shared/permissions";

/** Helpers the Guild Durable Object uses for roles, overrides and who may see a channel. Plain functions over SQLite. */

export const EVERYONE = "everyone";

export function ensureStructureSchema(sql: SqlStorage): void {
  sql.exec(`
  CREATE TABLE IF NOT EXISTS members (user_id TEXT PRIMARY KEY, joined_at INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS roles (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT, position INTEGER NOT NULL, perms INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS member_roles (
    user_id TEXT NOT NULL, role_id TEXT NOT NULL, PRIMARY KEY (user_id, role_id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS overrides (
    channel_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, allow INTEGER NOT NULL, deny INTEGER NOT NULL,
    PRIMARY KEY (channel_id, kind, target)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS channel_keys (
    channel_id TEXT NOT NULL, epoch INTEGER NOT NULL, recipient TEXT NOT NULL, sealed TEXT NOT NULL,
    uploader TEXT NOT NULL, sig TEXT NOT NULL, PRIMARY KEY (channel_id, epoch, recipient)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS mentions (
    channel_id TEXT NOT NULL, message_id INTEGER NOT NULL, user_id TEXT NOT NULL,
    PRIMARY KEY (channel_id, message_id, user_id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS pins (
    channel_id TEXT NOT NULL, message_id INTEGER NOT NULL, pinned_by TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (channel_id, message_id)
  ) WITHOUT ROWID;
  `);
  // Older guilds were created without this column (CREATE TABLE IF NOT EXISTS will not add it).
  const has = sql.exec("SELECT 1 FROM pragma_table_info('channels') WHERE name = 'slow_mode'").toArray().length > 0;
  if (!has) sql.exec("ALTER TABLE channels ADD COLUMN slow_mode INTEGER NOT NULL DEFAULT 0");
  // Per-server nickname (Phase 7b). Same guarded, idempotent pattern; null = no nickname.
  const hasNick = sql.exec("SELECT 1 FROM pragma_table_info('members') WHERE name = 'nickname'").toArray().length > 0;
  if (!hasNick) sql.exec("ALTER TABLE members ADD COLUMN nickname TEXT");
  // Phase 8: timeouts live on the member row the permission path already reads (no extra query, no alarm).
  const hasTimeout =
    sql.exec("SELECT 1 FROM pragma_table_info('members') WHERE name = 'timeout_until'").toArray().length > 0;
  if (!hasTimeout) sql.exec("ALTER TABLE members ADD COLUMN timeout_until INTEGER");
  // Phase 8: a channel whose viewers shrank must get a fresh key; any member may rotate while this is 1.
  const hasRotate =
    sql.exec("SELECT 1 FROM pragma_table_info('channels') WHERE name = 'rotate_pending'").toArray().length > 0;
  if (!hasRotate) sql.exec("ALTER TABLE channels ADD COLUMN rotate_pending INTEGER NOT NULL DEFAULT 0");
  sql.exec(`
  CREATE TABLE IF NOT EXISTS key_checks (
    channel_id TEXT NOT NULL, epoch INTEGER NOT NULL, check_value TEXT NOT NULL, PRIMARY KEY (channel_id, epoch)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS seal_rejects (
    channel_id TEXT NOT NULL, epoch INTEGER NOT NULL, recipient TEXT NOT NULL, uploader TEXT NOT NULL,
    PRIMARY KEY (channel_id, epoch, recipient, uploader)
  ) WITHOUT ROWID;
  `);
}

/** The error shape the Guild's RPC wrapper understands: "[status] message". */
export function fail(status: number, message: string, code?: string): never {
  throw new Error(`[${status}${code ? `|${code}` : ""}] ${message}`);
}

export const DEFAULT_EVERYONE_PERMS =
  P.view | P.send | P.embed | P.attach | P.react | P.invite | P.connect | P.speak | P.video | P.stream | P.useCommands;

type Sql = SqlStorage;

export const metaGet = (sql: Sql, k: string): string | undefined =>
  sql.exec("SELECT v FROM meta WHERE k = ?1", k).toArray()[0]?.v as string | undefined;

export function role(sql: Sql, id: string): Role | undefined {
  const r = sql.exec("SELECT id, position, perms FROM roles WHERE id = ?1", id).toArray()[0];
  return r ? { id: r.id as string, position: r.position as number, perms: r.perms as number } : undefined;
}

export function isMember(sql: Sql, userId: string): boolean {
  return sql.exec("SELECT 1 FROM members WHERE user_id = ?1", userId).toArray().length > 0;
}

export function memberContext(sql: Sql, userId: string): MemberContext {
  const everyone = role(sql, EVERYONE) ?? { id: EVERYONE, position: 0, perms: DEFAULT_EVERYONE_PERMS };
  const roles = sql
    .exec(
      "SELECT r.id, r.position, r.perms FROM member_roles m JOIN roles r ON r.id = m.role_id WHERE m.user_id = ?1",
      userId,
    )
    .toArray()
    .map((r) => ({ id: r.id as string, position: r.position as number, perms: r.perms as number }));
  return { userId, isOwner: metaGet(sql, "owner") === userId, everyone, roles };
}

export function overridesFor(sql: Sql, channelId: string): ChannelOverrides {
  return sql
    .exec("SELECT kind, target, allow, deny FROM overrides WHERE channel_id = ?1", channelId)
    .toArray()
    .map((o) => ({
      kind: o.kind as "role" | "user",
      target: o.target as string,
      allow: o.allow as number,
      deny: o.deny as number,
    }));
}

/**
 * The member row's timeout, read in the same query that proves membership: `undefined` = not a member,
 * `null` = no timeout. Expiry is judged by the caller against the clock; nothing is written when it passes.
 */
export function timeoutOf(sql: Sql, userId: string): number | null | undefined {
  const r = sql.exec("SELECT timeout_until FROM members WHERE user_id = ?1", userId).toArray()[0];
  return r ? ((r.timeout_until as number | null) ?? null) : undefined;
}

export const isTimedOut = (until: number | null | undefined, now = Date.now()): boolean =>
  typeof until === "number" && until > now;

/** Server-level permissions for a member (no channel). Non-members have none. Timed-out members lose write bits. */
export function serverPerms(sql: Sql, userId: string): number {
  const until = timeoutOf(sql, userId);
  if (until === undefined) return 0;
  return withTimeout(compute(memberContext(sql, userId), []), isTimedOut(until));
}

export function channelPerms(sql: Sql, userId: string, channelId: string): number {
  const until = timeoutOf(sql, userId);
  if (until === undefined) return 0;
  return withTimeout(compute(memberContext(sql, userId), overridesFor(sql, channelId)), isTimedOut(until));
}

/** Everyone who can see the channel right now: exactly the people who need an epoch key. */
export function viewers(sql: Sql, channelId: string): string[] {
  const ov = overridesFor(sql, channelId);
  return sql
    .exec("SELECT user_id FROM members")
    .toArray()
    .map((r) => r.user_id as string)
    .filter((id) => can(compute(memberContext(sql, id), ov), P.view));
}
