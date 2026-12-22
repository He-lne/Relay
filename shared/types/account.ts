import { type BubbleStyle } from "./colors";
import { type Settings } from "./settings";

export type Role = "user" | "admin";

export interface User {
  id: string;
  username: string;
  displayName: string;
  /** null = no profile picture. Changes whenever the picture changes (cache busting). */
  avatarVersion: number | null;
  /** Only present on the signed-in user's own profile. */
  role?: Role;
  /** Their chosen bubble style, shown to others (who can turn this off). */
  bubbleColor?: BubbleStyle;
  /** Discord-style custom status, e.g. "🎮 Playing". Empty = none. */
  statusText?: string;
}

/** The signed-in user, with their private settings. */
export interface Me extends User {
  role: Role;
  /** Site owner (Grimm): the only account that can review conversations. Every access is audited. */
  superAdmin: boolean;
  bio: string;
  settings: Settings;
  statusText: string;
  /** Extra public profile fields (null = unset). A status past its expiry reads as empty. */
  pronouns: string | null;
  statusEmoji: string | null;
  statusExpiresAt: number | null;
  bannerColor: string | null;
  profileAccent: string | null;
  /** Name style, avatar frame, card layout, links (shared/profileLook.ts). Always re-parsed on read. */
  profileLook: string | null;
  /** Two-step verification is on. */
  twoFactor: boolean;
}

/** A signed-in device (Settings → Privacy & security → Devices). */
export interface SessionInfo {
  /** Short public id (not the secret token). */
  id: string;
  device: string;
  location: string;
  createdAt: number;
  lastActiveAt: number;
  current: boolean;
}

export interface SecurityOverview {
  twoFactor: boolean;
  recoveryCodesLeft: number;
  sessionIdleDays: number;
  sessions: SessionInfo[];
}

/** "Automatically sign out devices that haven't been used for…" */
export const SESSION_IDLE_OPTIONS = [7, 30, 90, 180, 365] as const;

/** What other people can see when they open your profile. */
export interface Profile extends User {
  bio: string;
  lastSeenAt: number | null;
  createdAt: number;
  statusText: string;
  pronouns: string | null;
  statusEmoji: string | null;
  statusExpiresAt: number | null;
  bannerColor: string | null;
  profileAccent: string | null;
  profileLook: string | null;
  /** They turned on Do Not Disturb. */
  dnd: boolean;
}

/** A person you've blocked (for the settings list). */
export interface BlockedUser {
  id: string;
  username: string;
  displayName: string;
  avatarVersion: number | null;
  blockedAt: number;
}
