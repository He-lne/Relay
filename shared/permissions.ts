/**
 * Server permissions. Pure functions, no I/O: the Guild Durable Object calls `compute` on every action, and the
 * client uses the same code only to hide buttons (never to authorize).
 *
 * A 30-bit field keeps every operation inside JavaScript's 32-bit bitwise range.
 */
export const P = {
  view: 1 << 0,
  send: 1 << 1,
  embed: 1 << 2,
  attach: 1 << 3,
  react: 1 << 4,
  mentionAll: 1 << 5,
  manageMessages: 1 << 6,
  manageChannels: 1 << 7,
  manageRoles: 1 << 8,
  manageServer: 1 << 9,
  kick: 1 << 10,
  ban: 1 << 11,
  invite: 1 << 12,
  connect: 1 << 13,
  speak: 1 << 14,
  video: 1 << 15,
  stream: 1 << 16,
  muteOthers: 1 << 17,
  deafenOthers: 1 << 18,
  priority: 1 << 19,
  admin: 1 << 20,
  // Phase 8 moderation bits (existing roles are unchanged; owners and admins already pass).
  timeout: 1 << 21,
  viewAudit: 1 << 22,
  /** Webhooks and bots (steps 8h/8i, not built yet). */
  manageWebhooks: 1 << 23,
  manageInvites: 1 << 24,
  useCommands: 1 << 25,
} as const;

/** What a timed-out member loses. `view` stays so they can still read. */
export const TIMEOUT_STRIPPED =
  P.send | P.attach | P.embed | P.react | P.mentionAll | P.connect | P.speak | P.video | P.stream | P.invite;

/** Pure: permissions while timed out (admins and owners, who carry the admin bit through `compute`, are immune). */
export const withTimeout = (perms: number, timedOut: boolean): number =>
  timedOut && !(perms & P.admin) ? perms & ~TIMEOUT_STRIPPED : perms;

/** Every defined permission. */
export const ALL = Object.values(P).reduce((a, b) => a | b, 0);

export type PermissionName = keyof typeof P;

export interface Role {
  id: string;
  /** Higher is more powerful. @everyone is 0. */
  position: number;
  perms: number;
}

export interface Override {
  kind: "role" | "user";
  /** A role id (the @everyone role uses its own id) or a user id. */
  target: string;
  allow: number;
  deny: number;
}
export type ChannelOverrides = readonly Override[];

export interface MemberContext {
  userId: string;
  isOwner: boolean;
  everyone: Role;
  /** The member's roles, not including @everyone. */
  roles: readonly Role[];
}

export const can = (perms: number, needed: number): boolean => (perms & needed) === needed;

/**
 * The member's effective permissions in a channel (pass no overrides for the server level).
 * Order, as in Discord: base (@everyone | roles), ADMIN bypass, @everyone override, role overrides
 * (all denies, then all allows), user override. Without VIEW nothing else counts.
 */
export function compute(member: MemberContext, overrides: ChannelOverrides): number {
  if (member.isOwner) return ALL;
  let perms = member.everyone.perms;
  for (const r of member.roles) perms |= r.perms;
  if (perms & P.admin) return ALL;

  const own = new Set(member.roles.map((r) => r.id));
  const forEveryone = overrides.find((o) => o.kind === "role" && o.target === member.everyone.id);
  if (forEveryone) perms = (perms & ~forEveryone.deny) | forEveryone.allow;

  let deny = 0;
  let allow = 0;
  for (const o of overrides) {
    if (o.kind === "role" && o.target !== member.everyone.id && own.has(o.target)) {
      deny |= o.deny;
      allow |= o.allow;
    }
  }
  perms = (perms & ~deny) | allow;

  const forUser = overrides.find((o) => o.kind === "user" && o.target === member.userId);
  if (forUser) perms = (perms & ~forUser.deny) | forUser.allow;

  return perms & P.view ? perms & ALL : 0;
}

const top = (m: MemberContext): number => m.roles.reduce((n, r) => Math.max(n, r.position), 0);
const base = (m: MemberContext): number => m.roles.reduce((p, r) => p | r.perms, m.everyone.perms);

/**
 * May this member change `target` so it carries `newPerms`? Needs manageRoles (or admin), the role must sit
 * strictly below their highest role, and they cannot hand out permissions they do not hold themselves.
 */
export function canEditRole(member: MemberContext, target: Role, newPerms: number): boolean {
  if (member.isOwner) return true;
  const mine = base(member);
  if (!(mine & P.manageRoles) && !(mine & P.admin)) return false;
  if (target.position >= top(member)) return false;
  return mine & P.admin ? true : (newPerms & ~mine) === 0;
}

/** May this member act on another member (kick, ban, change roles)? Strictly lower top role, and not the owner. */
export function outranks(member: MemberContext, other: { isOwner: boolean; roles: readonly Role[] }): boolean {
  if (other.isOwner) return false;
  if (member.isOwner) return true;
  return top(member) > other.roles.reduce((n, r) => Math.max(n, r.position), 0);
}
