import {
  ALL,
  P,
  canEditRole,
  outranks,
  type MemberContext,
  type Override,
  type PermissionName,
  type Role,
} from "../../../shared/permissions";
import type { MemberEntry, MemberUser, Structure } from "../../../shared/types/guilds";
import { shownName } from "./names";

/** Pure helpers for the server management UI (no I/O, no React) so the rules can be unit tested. */

export type StructRole = Structure["roles"][number];

/** Permissions grouped for the editors. Order inside a group is the display order. */
export const PERMISSION_GROUPS: { id: string; names: PermissionName[] }[] = [
  { id: "general", names: ["view", "send", "embed", "attach", "react", "mentionAll"] },
  { id: "moderation", names: ["manageMessages", "kick", "ban", "timeout", "viewAudit", "invite"] },
  { id: "admin", names: ["manageChannels", "manageRoles", "manageServer", "admin"] },
  { id: "voice", names: ["connect", "speak", "video", "stream", "muteOthers", "deafenOthers", "priority"] },
];

/** The subset that makes sense on a single channel. */
export const CHANNEL_PERMISSION_GROUPS = PERMISSION_GROUPS.map((g) => ({
  ...g,
  names: g.names.filter(
    (n) => !["kick", "ban", "timeout", "viewAudit", "invite", "manageRoles", "manageServer", "admin"].includes(n),
  ),
})).filter((g) => g.names.length > 0);

export const hasPerm = (perms: number, name: PermissionName): boolean => (perms & P[name]) === P[name];

export const togglePerm = (perms: number, name: PermissionName, on: boolean): number =>
  on ? (perms | P[name]) & ALL : perms & ~P[name];

const EVERYONE_FALLBACK: Role = { id: "@everyone", position: 0, perms: 0 };

/** The @everyone role is the one at position 0. */
const everyoneOf = (roles: StructRole[]): StructRole | undefined => roles.find((r) => r.position === 0);

const asRole = (r: StructRole): Role => ({ id: r.id, position: r.position, perms: r.perms });

/** The viewer as the permission engine sees them. */
export function viewerContext(s: Pick<Structure, "me" | "roles">, userId = ""): MemberContext {
  const every = everyoneOf(s.roles);
  return {
    userId,
    isOwner: s.me.isOwner,
    everyone: every ? asRole(every) : EVERYONE_FALLBACK,
    roles: s.roles.filter((r) => r.position !== 0 && s.me.roleIds.includes(r.id)).map(asRole),
  };
}

export const canEditThisRole = (ctx: MemberContext, role: StructRole, newPerms: number): boolean =>
  canEditRole(ctx, asRole(role), newPerms);

/** May the viewer kick, ban or change the roles of this member? */
export function canActOnMember(
  ctx: MemberContext,
  s: Pick<Structure, "roles">,
  member: MemberEntry,
  ownerId: string | undefined,
): boolean {
  const roles = s.roles.filter((r) => r.position !== 0 && member.roleIds.includes(r.id)).map(asRole);
  return outranks(ctx, { isOwner: member.userId === ownerId, roles });
}

/** A role the viewer may hand out or take away: below their top role and carrying nothing they lack. */
export const canAssignRole = (ctx: MemberContext, role: StructRole): boolean =>
  role.position !== 0 && canEditRole(ctx, asRole(role), role.perms);

interface MemberGroup {
  role: StructRole | null; // null: members with no role (@everyone only)
  members: MemberEntry[];
}

/** The name shown for a member: nickname in this server, else display name, else username. */
export const displayName = (u: MemberUser | undefined, fallback: string): string => shownName(u, fallback);

/** Groups members by their highest-position role; roleless members go last. Names sorted inside each group. */
export function groupMembers(
  members: MemberEntry[],
  roles: StructRole[],
  users: Record<string, MemberUser>,
): MemberGroup[] {
  const real = roles.filter((r) => r.position !== 0);
  const byId = new Map(real.map((r) => [r.id, r]));
  const buckets = new Map<string, MemberEntry[]>();
  const none: MemberEntry[] = [];
  for (const m of members) {
    let top: StructRole | undefined;
    for (const id of m.roleIds) {
      const r = byId.get(id);
      if (r && (!top || r.position > top.position)) top = r;
    }
    if (!top) none.push(m);
    else buckets.set(top.id, [...(buckets.get(top.id) ?? []), m]);
  }
  const name = (m: MemberEntry) => displayName(users[m.userId], m.userId).toLocaleLowerCase();
  const sort = (l: MemberEntry[]) => [...l].sort((a, b) => name(a).localeCompare(name(b)));
  const out: MemberGroup[] = real
    .sort((a, b) => b.position - a.position)
    .filter((r) => buckets.has(r.id))
    .map((r) => ({ role: r, members: sort(buckets.get(r.id)!) }));
  if (none.length) out.push({ role: null, members: sort(none) });
  return out;
}

// ---- channel overrides ----

export type Tri = "allow" | "inherit" | "deny";
type Bits = Pick<Override, "allow" | "deny">;

export const triOf = (o: Bits | undefined, name: PermissionName): Tri =>
  !o ? "inherit" : o.allow & P[name] ? "allow" : o.deny & P[name] ? "deny" : "inherit";

export function withTri(o: Bits | undefined, name: PermissionName, tri: Tri): Bits {
  const bit = P[name];
  const allow = (o?.allow ?? 0) & ~bit;
  const deny = (o?.deny ?? 0) & ~bit;
  return { allow: tri === "allow" ? allow | bit : allow, deny: tri === "deny" ? deny | bit : deny };
}

/** True when the VIEW decision differs (the server then needs a key rotation so removed viewers lose the next key). */
export const viewChanged = (before: Bits | undefined, after: Bits | undefined): boolean =>
  triOf(before, "view") !== triOf(after, "view");

export const isEmptyOverride = (o: Bits | undefined): boolean => !o || (o.allow === 0 && o.deny === 0);

// ---- invites, joining, colours ----

export const inviteLink = (origin: string, code: string): string => `${origin}/?guild-join=${encodeURIComponent(code)}`;

/** Accepts a bare code or a full invite link. */
export function parseInviteCode(input: string): string {
  const raw = input.trim();
  const m = raw.match(/[?&]guild-join=([^&#\s]+)/);
  const code = m ? decodeURIComponent(m[1]) : raw;
  return /^[A-Za-z0-9_-]{4,64}$/.test(code) ? code : "";
}

/** Joining is allowed only when there are no rules, or the person explicitly accepted them. */
export const mustAcceptRules = (rules: string | undefined | null): boolean => !!rules && rules.trim().length > 0;
export const canJoin = (rules: string | undefined | null, accepted: boolean): boolean =>
  !mustAcceptRules(rules) || accepted;

export const isHexColor = (v: string): boolean => /^#[0-9a-fA-F]{6}$/.test(v);

export const EXPIRY_HOURS = [1, 24, 168, 720] as const;
export const MAX_USES = [1, 5, 25, 100] as const;
