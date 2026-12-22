import { type Role } from "./account";
import { type KeyBundle } from "./authV2";
import { type MessageKind } from "./messages";

export interface AdminUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  /** Site owner (can review conversations). */
  superAdmin: boolean;
  suspendedAt: number | null;
  createdAt: number;
  lastLoginAt: number | null;
  messageCount: number;
  activeSessions: number;
  avatarVersion: number | null;
  /** Has the app open right now. */
  online: boolean;
}

export interface AdminStats {
  users: number;
  admins: number;
  suspended: number;
  messages: number;
  rooms: number;
  newUsers7d: number;
  messages24h: number;
  activeSessions: number;
  /** Accounts that can review conversations (should be exactly 1: Grimm). */
  owners: number;
  onlineNow: number;
  pendingRequests: number;
  /** Last 14 days, oldest first. `day` is YYYY-MM-DD (UTC). */
  daily: { day: string; messages: number; signups: number }[];
  /** Most messages in the last 7 days. */
  topSenders: { id: string; username: string; displayName: string; avatarVersion: number | null; messages: number }[];
}

export interface AuditEntry {
  id: string;
  adminUsername: string;
  action: string;
  targetUsername: string | null;
  details: string | null;
  createdAt: number;
}

export interface AdminRoom {
  id: string;
  type: "dm" | "group";
  /** End-to-end encrypted secret chat: the owner can see who and when, never what. */
  secret: boolean;
  /** Group name. */
  name: string | null;
  status: "pending" | "accepted";
  members: { id: string; username: string; displayName: string; avatarVersion: number | null }[];
  messageCount: number;
  /** Preview of the latest message (view-once content never included). */
  lastPreview: string | null;
  lastActivity: number;
  createdAt: number;
}

export interface AdminUserUpdate {
  username?: string;
  displayName?: string;
  role?: Role;
  suspended?: boolean;
  /** New credentials derived in the admin's browser (see authV2.ts); replaces the user's password and sealed keys. */
  authKey?: string;
  salt?: string;
  keys?: KeyBundle;
  /** Turns off the user's two-step verification (they lost their phone and recovery codes). */
  resetTwoFactor?: boolean;
}

export const REPORT_REASONS = {
  spam: "Spam or scam",
  harassment: "Harassment or bullying",
  hate: "Hate speech",
  violence: "Violence or threats",
  sexual: "Sexual content",
  impersonation: "Pretending to be someone",
  other: "Something else",
} as const;

export type ReportReason = keyof typeof REPORT_REASONS;

/** A report, as admins see it. */
export interface AdminReport {
  id: string;
  reason: ReportReason;
  details: string | null;
  status: "open" | "resolved" | "dismissed";
  createdAt: number;
  reporter: { id: string; username: string; displayName: string } | null;
  target: { id: string; username: string; displayName: string; suspended: boolean } | null;
  roomId: string | null;
  /** What was reported, copied at the time of the report. */
  snapshot: { kind: MessageKind; body: string; createdAt: number; encrypted?: boolean } | null;
  resolvedBy: string | null;
}

/** Owner-controlled, site-wide settings. */
export interface SiteSettings {
  /** Banner shown to everyone, or null. */
  announcement: { text: string; createdAt: number } | null;
  /** Whether new people can create accounts. */
  registrationOpen: boolean;
  /** While on, only admins can use the app; everyone else sees a maintenance screen. */
  maintenance: boolean;
  /** Owner kill switch: off stops every webhook post, bot connection and slash command (Phase 8h/8i). */
  bots: boolean;
}
