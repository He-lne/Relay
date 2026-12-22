import type { AutomodConfig } from "../automod";
import type { BotSummary } from "../bots";
/** Shapes shared by the Guild Durable Object, the Worker routes and the client. */

export const CHANNEL_TYPES = ["text", "announcement", "forum", "voice"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export interface ChannelInfo {
  id: string;
  name: string;
  position: number;
  categoryId: string | null;
  type: ChannelType;
  topic: string;
  isPrivate: boolean;
  /** The channel key epoch messages must use right now. */
  epoch: number;
  lastReadId: number;
  unread: number;
  /** Unread messages that mention me (by name, by one of my roles, or @everyone), capped at 100. */
  mentions: number;
  /** Seconds a person without manage rights must wait between messages (0 = off). */
  slowMode: number;
  /** True after someone lost access: any viewer may rotate the key once (POST /rotate), then it clears. */
  rotatePending?: boolean;
  /** Webhooks and bots may post plaintext-marked messages here (a manager switched it on; default off). */
  allowPlain?: boolean;
}

/** Who a message pings. Metadata the sender supplies (the server cannot read the ciphertext). */
export interface MessageMentions {
  users: string[];
  roles: string[];
  everyone: boolean;
}

/** A channel key sealed to one member (built and signed in the sender's browser; the server never sees the key). */
export interface SealInput {
  recipient: string;
  sealed: string;
  uploader: string;
  sig: string;
}
export interface SealRow {
  epoch: number;
  sealed: string;
  uploader: string;
  sig: string;
  /**
   * Public HMAC(channelKey, "relay-keycheck" | channelId | epoch), base64url, set by whoever created the epoch.
   * After opening a seal the client recomputes it; a mismatch means a poisoned seal (call POST /keys/reject).
   */
  keyCheck?: string | null;
}

export interface NewChannel {
  /** Chosen by the creator's browser, because the key seals are signed over it. */
  id: string;
  name: string;
  type: ChannelType;
  categoryId: string | null;
  topic: string;
  isPrivate: boolean;
  seals: SealInput[];
  /** Key check of epoch 1 (see SealRow.keyCheck). Optional for old clients; new clients always send it. */
  keyCheck?: string;
}

export interface Structure {
  me: { perms: number; roleIds: string[]; isOwner: boolean; timeoutUntil?: number | null };
  channels: ChannelInfo[];
  categories: { id: string; name: string; position: number }[];
  roles: { id: string; name: string; color: string | null; position: number; perms: number }[];
  /** The server's automod rules (plaintext config every member's client needs); null until a manager sets them. */
  automod?: AutomodConfig | null;
  settings?: ServerSettings;
  /** This server's bots with their slash commands (no tokens). Absent or empty when there are none. */
  bots?: BotSummary[];
}

export interface GuildMessage {
  id: number;
  channelId: string;
  authorId: string;
  body: string;
  replyTo: number | null;
  createdAt: number;
  editedAt: number | null;
  reactions: Record<string, string[]>;
  epoch: number;
  clientId: string;
  mentions: MessageMentions;
  /** Webhook and bot posts: epoch 0, `body` is plain text, `authorName` is the name shown (author is "wh:..." or "bot:..."). */
  plain?: true;
  authorName?: string;
}

export interface MemberEntry {
  userId: string;
  joinedAt: number;
  roleIds: string[];
  /** Per-server nickname (null or absent = none). */
  nickname?: string | null;
  /** While in the future the member is timed out (read-only); null or absent = not timed out. */
  timeoutUntil?: number | null;
}

/** A member's public identity keys (base64url raw), as the server lists them. Clients pin these on first sight. */
export interface MemberUser {
  id: string;
  username: string;
  displayName: string;
  x25519: string | null;
  ed25519: string | null;
  /** Public profile fields carried by the members list (no bio; an expired status is already filtered out). */
  pronouns?: string | null;
  bannerColor?: string | null;
  profileAccent?: string | null;
  profileLook?: string | null;
  statusText?: string | null;
  statusEmoji?: string | null;
  statusExpiresAt?: number | null;
  /** This server's nickname for them, merged in by the client from the member row. */
  nickname?: string | null;
}

export interface GuildSummary {
  id: string;
  name: string;
  ownerId: string;
}

export interface InvitePreviewInfo {
  name: string;
  rules: string;
  memberCount: number;
}

export interface InviteRow {
  code: string;
  createdBy: string;
  /** Username of the creator (null if the account is gone). */
  creator?: string | null;
  expiresAt: number;
  maxUses: number;
  uses: number;
}

/** Server-wide settings every member's client reads (they decide defaults, not secrets). */
export interface ServerSettings {
  /** Notification level for people who have not chosen one (global or per-server). */
  defaultNotifyLevel: "all" | "mentions" | "nothing";
  /** How long the audit log keeps rows (the row cap still wins on busy servers). */
  auditRetentionDays: number;
}
