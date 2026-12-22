import type { AuditAction, ReportAction, ReportReason, ReportStatus } from "../moderation";

/** Moderation API shapes (Phase 8, steps 8a-8e). Endpoint list: docs/PHASE8_PLAN.md "API as built". */

export interface AuditEntry {
  id: number;
  at: number;
  /** User id of the person who did it. */
  actor: string;
  action: AuditAction;
  /** User id (members) or the affected id; null when the action has no target. */
  target: string | null;
  /** Small fixed-shape object, at most 200 bytes of JSON. Moderator reasons are plaintext to the server. */
  meta: Record<string, string | number>;
}
export interface AuditPage {
  entries: AuditEntry[];
  /** Pass as `before` for the next (older) page; null at the end. */
  next: number | null;
}

export interface TimeoutRequest {
  minutes: number;
  reason?: string;
}
export interface TimeoutResult {
  userId: string;
  until: number;
}

export interface BanRequest {
  userId: string;
  reason?: string;
  /** 0 (keep), 1 or 24: delete that author's messages from the last N hours (at most 200 per call). */
  purgeHours?: 0 | 1 | 24;
}
export interface BanResult {
  rotationNeeded: true;
  purged: number;
  /** True when the 200-message cap stopped the purge; run the ban again (it is idempotent) to remove more. */
  morePurge: boolean;
}
export interface BanEntry {
  userId: string;
  username: string;
  createdAt: number;
  reason: string | null;
  bannedBy: string;
}

export interface BulkDeleteResult {
  deleted: number;
}

export interface ReportRequest {
  reason: ReportReason;
  note?: string;
}
/** A copy of the stored ciphertext row. The moderator's client decrypts it with the channel key for `epoch`. */
export interface ReportSnapshot {
  body: string;
  epoch: number;
  clientId: string;
  createdAt: number;
}
export interface Report {
  id: number;
  channelId: string;
  messageId: number;
  reporter: string;
  author: string;
  reason: ReportReason;
  note: string;
  snapshot: ReportSnapshot;
  status: ReportStatus;
  handledBy: string | null;
  at: number;
}
export interface HandleReportRequest {
  status: Exclude<ReportStatus, "open">;
  action?: ReportAction;
}

/** Socket frames added in Phase 8 (server to client). */
export type ModFrame =
  | { type: "member-timeout"; userId: string; until: number | null }
  | { type: "bulk-delete"; channelId: string; ids: number[] }
  | { type: "message-removed"; channelId: string; id: number; reason: string | null }
  | { type: "reports-open"; count: number }
  | { type: "seal-wanted"; channelId: string; userId: string; epoch: number }
  | BotFrame;

/** Slash-command frames (Phase 8i, server to the person who invoked): sent only to the invoker's sockets. */
export type BotFrame =
  | { type: "interaction-sent"; id: string; botId: string; command: string }
  | {
      type: "interaction-error";
      code: "bot_offline" | "rate_limited" | "forbidden" | "invalid" | "unknown" | "off";
      command?: string;
    }
  | {
      type: "interaction-response";
      id: string;
      botId: string;
      botName: string;
      command: string;
      channelId: string;
      content: string;
    };
