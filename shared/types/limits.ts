import { type MediaKind } from "./messages";

export const LIMITS = {
  usernameMin: 3,
  usernameMax: 20,
  displayNameMax: 40,
  bioMax: 160,
  passwordMin: 8,
  passwordMax: 128,
  messageMax: 4000,
  /** Per-kind upload limits. Files are stored in 1 MB chunks, so they can exceed SQLite's 2 MB value cap. */
  uploadMaxBytes: {
    image: 8_000_000,
    voice: 6_000_000,
    video: 20_000_000,
    file: 20_000_000,
  } satisfies Record<MediaKind, number>,
  avatarMaxBytes: 200_000,
  imageMaxDimension: 1600,
  voiceMaxSeconds: 300,
  fileNameMax: 120,
  groupNameMax: 50,
  announcementMax: 500,
  /** Encrypted bodies are longer than the text inside them. */
  cipherMax: 24_000,
  statusMax: 70,
  pollQuestionMax: 300,
  pollOptionMax: 100,
  pollOptionsMin: 2,
  pollOptionsMax: 10,
  reportDetailsMax: 1000,
  scheduledPerChat: 50,
} as const;

export const IMAGE_TYPES = ["image/webp", "image/jpeg", "image/png", "image/gif"] as const;

export const AUDIO_TYPES = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/aac"] as const;

export const VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime"] as const;

/** File types that can run code on someone's computer are refused. */
export const BLOCKED_EXTENSIONS = [
  "exe",
  "msi",
  "bat",
  "cmd",
  "com",
  "scr",
  "pif",
  "ps1",
  "vbs",
  "vbe",
  "js",
  "jse",
  "wsf",
  "wsh",
  "hta",
  "cpl",
  "reg",
  "lnk",
  "jar",
  "dll",
  "sys",
  "msc",
  "application",
];

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
