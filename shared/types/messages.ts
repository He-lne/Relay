/** @username mentions inside a message. */
export const MENTION_RE = /(^|[^\w@])@([a-zA-Z0-9_]{3,20})(?!\w)/g;

export function mentionedUsernames(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(MENTION_RE)) out.add(m[2].toLowerCase());
  return [...out];
}

/** Encrypted message bodies: prefix + base64url(12-byte IV) + "." + base64url(ciphertext). */
export const E2E_PREFIX = "e2e1.";

export const E2E_RE = /^e2e1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,32000}$/;

export function isEncrypted(body: string): boolean {
  return body.startsWith(E2E_PREFIX);
}

/** Title, description and site name of a web page (never images: they'd load from other sites). */
export interface LinkPreview {
  url: string;
  title: string;
  description: string;
  siteName: string;
}

export type MessageKind = "text" | "image" | "voice" | "video" | "file" | "call" | "poll";

export type MediaKind = Exclude<MessageKind, "text" | "call" | "poll">;

/** A poll: the question is the message body. */
export interface PollInfo {
  options: string[];
  /** People can pick more than one answer. */
  multiple: boolean;
}

/** A call record shown in the chat ("Missed video call", "Voice call · 3:20"). */
export interface CallInfo {
  video: boolean;
  status: "ended" | "missed" | "declined" | "busy" | "failed";
  /** Seconds, for calls that connected. */
  duration?: number;
}

export interface MediaMeta {
  mime: string;
  size: number;
  /** Original file name (documents). Taken from the server's stored copy. */
  name?: string;
  width?: number;
  height?: number;
  /** Seconds (voice / video). */
  duration?: number;
  /** 0–1 amplitudes for drawing the voice waveform. */
  waveform?: number[];
  /** Photo can be opened once by each recipient, then it's destroyed. */
  viewOnce?: boolean;
  /** Call records only. */
  call?: CallInfo;
  /** Sent with "Forward". */
  forwarded?: boolean;
  /** Poll messages only. */
  poll?: PollInfo;
  /** Sent without sound (no alerts for the people receiving it). */
  silent?: boolean;
}

export interface ReplyPreview {
  id: string;
  userId: string;
  displayName: string;
  kind: MessageKind;
  body: string;
  deleted: boolean;
}

export interface Message {
  id: string;
  roomId: string;
  userId: string;
  username: string;
  displayName: string;
  kind: MessageKind;
  body: string;
  mediaId: string | null;
  meta: MediaMeta | null;
  replyTo: ReplyPreview | null;
  /** userId -> emoji */
  reactions: Record<string, string>;
  /** View-once photos: who has opened it. */
  viewedBy: string[];
  editedAt: number | null;
  deletedAt: number | null;
  createdAt: number;
  /** Pinned to the top of the chat (shared by everyone). */
  pinnedAt: number | null;
  /** Disappearing messages: when it will be removed. */
  expiresAt: number | null;
  /** Polls: userId -> the options they picked. */
  votes?: Record<string, number[]>;
  /** Echoed back to the sender so the optimistic copy can be replaced. */
  clientId?: string;
}

/** A page of history. `hasMore` = older messages exist; `hasNewer` = newer ones exist (after jumping back in time). */
export interface MessagePage {
  messages: Message[];
  hasMore: boolean;
  hasNewer: boolean;
  readState: Record<string, number>;
}

export type GalleryTab = "media" | "files" | "links" | "voice";

/** Extra tabs in chat info that come from their own endpoints. */
export type InfoTab = GalleryTab | "starred" | "members";

/** Text used for sidebar previews and notifications. */
export function messagePreview(m: {
  kind: MessageKind;
  body: string;
  deletedAt?: number | null;
  meta?: MediaMeta | null;
}): string {
  if (m.deletedAt) return "Message deleted";
  if (isEncrypted(m.body)) return "🔒 Encrypted message";
  if (m.kind === "image") return m.meta?.viewOnce ? "📷 View-once photo" : m.body ? `📷 ${m.body}` : "📷 Photo";
  if (m.kind === "video") return m.meta?.viewOnce ? "🎥 View-once video" : m.body ? `🎥 ${m.body}` : "🎥 Video";
  if (m.kind === "voice") return "🎤 Voice message";
  if (m.kind === "file") return `📄 ${m.meta?.name ?? "Document"}`;
  if (m.kind === "call") return callLabel(m.meta?.call);
  if (m.kind === "poll") return `📊 ${m.body}`;
  return m.body;
}

export function callLabel(call: CallInfo | undefined): string {
  const kind = call?.video ? "video call" : "voice call";
  const icon = call?.video ? "📹" : "📞";
  switch (call?.status) {
    case "missed":
      return `${icon} Missed ${kind}`;
    case "declined":
      return `${icon} Declined ${kind}`;
    case "busy":
      return `${icon} ${capitalize(kind)} · busy`;
    case "failed":
      return `${icon} ${capitalize(kind)} · couldn't connect`;
    default: {
      const d = Math.round(call?.duration ?? 0);
      return `${icon} ${capitalize(kind)}${d ? ` · ${Math.floor(d / 60)}:${String(d % 60).padStart(2, "0")}` : ""}`;
    }
  }
}

function capitalize(s: string): string {
  return s[0].toUpperCase() + s.slice(1);
}
