import { type User } from "./account";

export interface Room {
  id: string;
  type: "dm" | "group";
  name: string | null;
  /** For DMs: the other person. */
  peer: User | null;
  lastMessage: { preview: string; createdAt: number; userId: string } | null;
  unreadCount: number;
  createdAt: number;
  /** "pending" = a friend request that hasn't been accepted yet (no messages allowed). */
  status: "pending" | "accepted";
  /** Who sent the request (pending rooms only). */
  requestedBy: string | null;
  /** You blocked the other person (you can unblock). */
  blocked: boolean;
  /** The other person blocked you. */
  blockedMe: boolean;
  /** Your role in this chat (groups: admins can rename, add and remove people). */
  role: "member" | "admin";
  memberCount: number;
  /** Disappearing messages timer in ms, or null when off. */
  disappearMs: number | null;
  /** End-to-end encrypted secret chat (1:1, readable only on the two devices that set it up). */
  secret: boolean;
  /** "Saved Messages": your own private notepad. */
  saved: boolean;
  /** Your own chat-list preferences. */
  pinned: boolean;
  archived: boolean;
  /** Muted until this time (ms), or null. MUTE_FOREVER = muted until you unmute. */
  mutedUntil: number | null;
  /** Groups: only admins can send messages (an announcement channel). */
  adminsOnly: boolean;
  /** Groups: members can send one message every this many ms (0 = off). Admins are exempt. */
  slowModeMs: number;
  /** Groups: the invite link code (only shown to group admins). */
  inviteCode: string | null;
  /** Unread messages that @mention you. */
  mentions: number;
  /** Groups: the group photo (null = none). Changes whenever the photo changes. */
  avatarVersion: number | null;
}

/** Someone banned from a group (can't rejoin with an invite link). */
export interface GroupBan {
  id: string;
  username: string;
  displayName: string;
  avatarVersion: number | null;
  bannedAt: number;
}

/** A message waiting to be sent at a set time (Telegram's "Schedule message"). */
export interface ScheduledMessage {
  id: string;
  body: string;
  sendAt: number;
  silent: boolean;
  replyToId: string | null;
}

export const SCHEDULE_MAX_DAYS = 365;

/** What someone sees before joining a group from an invite link. */
export interface InvitePreview {
  code: string;
  roomId: string;
  name: string;
  memberCount: number;
  /** Already in the group. */
  member: boolean;
}

export const SLOW_MODE_OPTIONS: { label: string; ms: number }[] = [
  { label: "Off", ms: 0 },
  { label: "10 seconds", ms: 10_000 },
  { label: "30 seconds", ms: 30_000 },
  { label: "1 minute", ms: 60_000 },
  { label: "5 minutes", ms: 300_000 },
  { label: "15 minutes", ms: 900_000 },
  { label: "1 hour", ms: 3_600_000 },
];

/** Public keys of a secret chat's two devices. Private keys never leave the device. */
export interface SecretInfo {
  roomId: string;
  initiatorId: string;
  keys: { userId: string; deviceId: string; publicKey: string }[];
}

export const MUTE_FOREVER = 32503680000000; // year 3000

export function isMuted(room: Pick<Room, "mutedUntil">, now = Date.now()): boolean {
  return room.mutedUntil !== null && room.mutedUntil > now;
}

/** A person in a group, as shown in group info. */
export interface GroupMember extends User {
  groupRole: "member" | "admin";
}

/** Timers you can pick for disappearing messages. */
export const DISAPPEAR_OPTIONS: { label: string; ms: number | null }[] = [
  { label: "Off", ms: null },
  { label: "30 seconds", ms: 30 * 1000 },
  { label: "5 minutes", ms: 5 * 60 * 1000 },
  { label: "1 hour", ms: 60 * 60 * 1000 },
  { label: "24 hours", ms: 24 * 60 * 60 * 1000 },
  { label: "7 days", ms: 7 * 24 * 60 * 60 * 1000 },
  { label: "90 days", ms: 90 * 24 * 60 * 60 * 1000 },
];

export function disappearLabel(ms: number | null): string {
  return DISAPPEAR_OPTIONS.find((o) => o.ms === ms)?.label ?? "Custom";
}
