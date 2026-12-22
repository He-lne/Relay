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
}

export interface Structure {
  me: { perms: number; roleIds: string[]; isOwner: boolean };
  channels: ChannelInfo[];
  categories: { id: string; name: string; position: number }[];
  roles: { id: string; name: string; color: string | null; position: number; perms: number }[];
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
}

export interface MemberEntry {
  userId: string;
  joinedAt: number;
  roleIds: string[];
  /** Per-server nickname (null or absent = none). */
  nickname?: string | null;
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
  expiresAt: number;
  maxUses: number;
  uses: number;
}
