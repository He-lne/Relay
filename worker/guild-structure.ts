import { can, compute, P, type ChannelOverrides, type MemberContext, type Role } from "../shared/permissions";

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
}

export const DEFAULT_EVERYONE_PERMS =
  P.view | P.send | P.embed | P.attach | P.react | P.invite | P.connect | P.speak | P.video | P.stream;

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

/** Server-level permissions for a member (no channel). Non-members have none. */
export function serverPerms(sql: Sql, userId: string): number {
  return isMember(sql, userId) ? compute(memberContext(sql, userId), []) : 0;
}

export function channelPerms(sql: Sql, userId: string, channelId: string): number {
  if (!isMember(sql, userId)) return 0;
  return compute(memberContext(sql, userId), overridesFor(sql, channelId));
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
