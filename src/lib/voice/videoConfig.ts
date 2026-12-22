/**
 * Pure helpers for camera and screenshare: constraint builders, bitrate and codec choices, descriptor building,
 * watch-set selection and error-code mapping. No DOM access except where a guard is passed in, so all of it is unit tested.
 * Limits mirror worker/guild-voice.ts (never import worker code into the client).
 */
import type { Descriptor, Egress, MediaKind, Participant } from "./types";

export const CAMERA_MAX_KBPS = 2500;
export const SCREEN_MAX_KBPS = 12000;
/** Only with `confirm4k: true` on the descriptor. */
export const SCREEN_4K_MAX_KBPS = 20000;
export const SCREEN_AUDIO_KBPS = 64;
export const MIN_SCREEN_KBPS = 1000;
export const MAX_REMOTE_VIDEOS = 6;
/** One `tracks/new` call takes at most this many tracks. */
export const MAX_PULL_BATCH = 20;
/** A viewer reports a stream only when the inbound rate is above this multiple of the declared rate. */
export const RATE_REPORT_FACTOR = 1.5;

export type CameraRes = 360 | 480 | 720 | 1080;
export type ScreenRes = 720 | 1080 | 1440 | 2160;
export type Fps = 15 | 30 | 60;
export type CodecPref = "auto" | "av1" | "vp9" | "h264";
export type ContentHint = "motion" | "detail";

export interface VideoSettings {
  deviceId: string;
  cameraResolution: CameraRes;
  cameraFps: Fps;
  cameraMirror: boolean;
  screenResolution: ScreenRes;
  screenFps: Fps;
  screenBitrateKbps: number;
  screenContentHint: ContentHint;
  screenShareAudio: boolean;
  codec: CodecPref;
  autoWatch: boolean;
  confirm4k: boolean;
}

const WIDTH: Record<number, number> = { 360: 640, 480: 854, 720: 1280, 1080: 1920, 1440: 2560, 2160: 3840 };
const clampN = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const snap = <T extends number>(v: number, allowed: readonly T[], fallback: T): T =>
  (allowed.includes(v as T) ? v : fallback) as T;

export const sanitizeCameraRes = (v: number): CameraRes => snap<CameraRes>(v, [360, 480, 720, 1080], 720);
export const sanitizeScreenRes = (v: number): ScreenRes => snap<ScreenRes>(v, [720, 1080, 1440, 2160], 1080);
export const sanitizeFps = (v: number): Fps => snap<Fps>(v, [15, 30, 60], 30);

/** 60 fps is only offered up to 720p (above it the camera is capped at 30). */
export const cameraFpsCap = (res: CameraRes): Fps => (res > 720 ? 30 : 60);

export interface CameraPlan {
  width: number;
  height: number;
  fps: Fps;
  maxKbps: number;
}
export interface ScreenPlan {
  width: number;
  height: number;
  fps: Fps;
  maxKbps: number;
  /** 4K, or a rate above the plain 12000 kbps cap: the sharer must confirm. */
  needsConfirm: boolean;
  /** The rate is set by the 20000 kbps server cap rather than by the picked quality (4K60). */
  qualityLimited: boolean;
}

const CAMERA_BASE_KBPS: Record<CameraRes, number> = { 360: 500, 480: 800, 720: 1500, 1080: 2500 };

/** What the camera will really use: capped fps above 720p, and 1080p30 at most while the egress level is `warn`. */
export function cameraPlan(
  s: Pick<VideoSettings, "cameraResolution" | "cameraFps">,
  egress: Egress = "ok",
): CameraPlan {
  const height = sanitizeCameraRes(s.cameraResolution);
  let fps = Math.min(sanitizeFps(s.cameraFps), cameraFpsCap(height)) as Fps;
  if (egress !== "ok") fps = Math.min(fps, 30) as Fps;
  const factor = fps === 60 ? 1.5 : fps === 15 ? 0.7 : 1;
  const maxKbps = Math.min(CAMERA_MAX_KBPS, Math.round((CAMERA_BASE_KBPS[height] * factor) / 50) * 50);
  return { width: WIDTH[height], height, fps, maxKbps };
}

/** Screen: at `warn` the share falls back to 1080p30 and at most 8000 kbps. The user's bitrate is clamped to 1000-20000. */
export function screenPlan(
  s: Pick<VideoSettings, "screenResolution" | "screenFps" | "screenBitrateKbps">,
  egress: Egress = "ok",
): ScreenPlan {
  let height = sanitizeScreenRes(s.screenResolution);
  let fps = sanitizeFps(s.screenFps);
  let kbps = clampN(Math.round(Number(s.screenBitrateKbps) || 6000), MIN_SCREEN_KBPS, SCREEN_4K_MAX_KBPS);
  if (egress !== "ok") {
    height = Math.min(height, 1080) as ScreenRes;
    fps = Math.min(fps, 30) as Fps;
    kbps = Math.min(kbps, 8000);
  }
  return {
    width: WIDTH[height],
    height,
    fps,
    maxKbps: kbps,
    needsConfirm: height === 2160 || kbps > SCREEN_MAX_KBPS,
    qualityLimited: height === 2160 && fps === 60,
  };
}

export function cameraConstraints(plan: CameraPlan, deviceId: string): MediaStreamConstraints {
  return {
    audio: false,
    video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      width: { ideal: plan.width },
      height: { ideal: plan.height },
      frameRate: { ideal: plan.fps, max: plan.fps },
    },
  };
}

/** `applyConstraints` form of the same plan (no device: the track already has one). */
export const cameraTrackConstraints = (plan: CameraPlan): MediaTrackConstraints => ({
  width: { ideal: plan.width },
  height: { ideal: plan.height },
  frameRate: { ideal: plan.fps, max: plan.fps },
});

export function displayConstraints(plan: ScreenPlan, audio: boolean): DisplayMediaStreamOptions {
  return {
    video: {
      width: { ideal: plan.width },
      height: { ideal: plan.height },
      frameRate: { ideal: plan.fps, max: plan.fps },
    },
    audio,
  };
}

/** Declared descriptors for what I am publishing. `confirm4k` is only set once the sharer confirmed (or opted out of the dialog). */
export function screenDescriptors(
  plan: ScreenPlan,
  names: { screen: string; audio: string },
  withAudio: boolean,
  confirmed: boolean,
): Descriptor[] {
  const out: Descriptor[] = [
    {
      kind: "screen",
      trackName: names.screen,
      maxKbps: plan.maxKbps,
      ...(plan.maxKbps > SCREEN_MAX_KBPS && confirmed ? { confirm4k: true } : {}),
    },
  ];
  if (withAudio) out.push({ kind: "screen-audio", trackName: names.audio, maxKbps: SCREEN_AUDIO_KBPS });
  return out;
}

/** Track names must match [\w .:+-]{1,64} and never be "audio" (the mic). Unique per publish. */
export const TRACK_NAME_RE = /^[\w .:+-]{1,64}$/;
let nameSeq = 0;
export function newTrackName(prefix: "cam" | "scr" | "scra"): string {
  nameSeq = (nameSeq + 1) % 1_000_000;
  return `${prefix}-${Date.now().toString(36)}-${nameSeq.toString(36)}`;
}

// ---- codecs ----

const MIME: Record<Exclude<CodecPref, "auto">, string> = { av1: "video/av1", vp9: "video/vp9", h264: "video/h264" };
const AUTO_ORDER = ["video/av1", "video/vp9", "video/h264"];

/**
 * Orders the sender's own codec capabilities (never invents one): the picked codec first, then AV1 > VP9 > H.264,
 * then everything else (VP8, rtx, red...). Nothing is removed, so the SFU can still answer with what it supports.
 */
export function orderCodecs<T extends { mimeType: string }>(codecs: readonly T[], pref: CodecPref): T[] {
  const order = pref === "auto" ? AUTO_ORDER : [MIME[pref], ...AUTO_ORDER.filter((m) => m !== MIME[pref])];
  const rank = (c: T) => {
    const i = order.indexOf(c.mimeType.toLowerCase());
    return i === -1 ? order.length : i;
  };
  return codecs
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map((x) => x.c);
}

// ---- browser guards ----

export const pipSupported = (
  doc: Pick<Document, "pictureInPictureEnabled"> | undefined = globalThis.document,
): boolean => !!doc && doc.pictureInPictureEnabled === true;

export const displayMediaSupported = (): boolean =>
  typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";

// ---- permissions ----

export type VideoGate = "ok" | "needsPermission";
export const gateFor = (perms: number | null, bit: number): VideoGate =>
  perms === null || (perms & bit) === bit ? "ok" : "needsPermission";

// ---- errors ----

const PULL_CODES = new Set([
  "not_in_call",
  "forbidden",
  "deafened",
  "undeclared",
  "already_pulled",
  "rate_limited",
  "voice_limit",
  "video_limit",
  "video_quality",
  "too_many_videos",
  "too_much_video",
]);
const MEDIA_CODES = new Set([
  "not_in_call",
  "rate_limited",
  "bad_descriptor",
  "no_permission",
  "too_fast",
  "needs_confirm4k",
  "too_many_shares",
  "stripped",
]);
/** i18n key for a pull error code from `/voice/tracks`. Unknown codes get the generic text. */
export const pullErrorKey = (code: string | undefined): string =>
  `guild.video.err.pull.${code && PULL_CODES.has(code) ? code : "generic"}`;
/** i18n key for a `voice-media-error` code. */
export const mediaErrorKey = (code: string | undefined): string =>
  `guild.video.err.media.${code && MEDIA_CODES.has(code) ? code : "generic"}`;

// ---- participants / watch set ----

export const tileKey = (sessionId: string, kind: "camera" | "screen") => `${sessionId}|${kind}`;
export const splitTileKey = (key: string): { sessionId: string; kind: "camera" | "screen" } => {
  const i = key.lastIndexOf("|");
  return { sessionId: key.slice(0, i), kind: key.slice(i + 1) as "camera" | "screen" };
};

export const descriptorOf = (p: Pick<Participant, "media"> | undefined, kind: MediaKind): Descriptor | undefined =>
  p?.media?.find((d) => d.kind === kind);

/** Same streams (kind and track name) on both sides, ignoring order and rates. */
export function sameMedia(a: readonly Descriptor[] | undefined, b: readonly Descriptor[] | undefined): boolean {
  const k = (l: readonly Descriptor[] | undefined) =>
    (l ?? [])
      .map((d) => `${d.kind}:${d.trackName}`)
      .sort()
      .join(",");
  return k(a) === k(b);
}

/** Every stream other people declared in my channel (tile keys, join order). */
export function availableStreams(list: readonly Participant[], meSession: string | null): string[] {
  const out: string[] = [];
  for (const p of list) {
    if (!p.sessionId || p.sessionId === meSession) continue;
    for (const kind of ["screen", "camera"] as const) if (descriptorOf(p, kind)) out.push(tileKey(p.sessionId, kind));
  }
  return out;
}

export interface WatchInput {
  explicit: Iterable<string>;
  dismissed: ReadonlySet<string>;
  available: readonly string[];
  autoWatch: boolean;
  egress: Egress;
  deafened: boolean;
}
/**
 * The tiles I should be pulling. Explicit Watch clicks first, then (autoWatchStreams) any other stream, at most 6 videos
 * in all. At `critical`/`full` egress, or while deafened, none: the server refuses them anyway.
 */
export function wantedStreams(w: WatchInput, max = MAX_REMOTE_VIDEOS): string[] {
  if (w.egress === "critical" || w.egress === "full" || w.deafened) return [];
  const avail = new Set(w.available);
  const out: string[] = [];
  for (const k of w.explicit) if (avail.has(k) && !out.includes(k) && out.length < max) out.push(k);
  if (w.autoWatch)
    for (const k of w.available) if (!w.dismissed.has(k) && !out.includes(k) && out.length < max) out.push(k);
  return out;
}

/** Track requests for one tile: the video, plus the share's system audio when it is declared. */
export function tracksForTile(p: Pick<Participant, "media" | "sessionId"> | undefined, kind: "camera" | "screen") {
  if (!p) return [];
  const out: { sessionId: string; trackName: string; kind: MediaKind }[] = [];
  const v = descriptorOf(p, kind);
  if (v) out.push({ sessionId: p.sessionId, trackName: v.trackName, kind });
  if (kind === "screen") {
    const a = descriptorOf(p, "screen-audio");
    if (v && a) out.push({ sessionId: p.sessionId, trackName: a.trackName, kind: "screen-audio" });
  }
  return out;
}

// ---- rate reports ----

/** Inbound video kbps per mid from two getStats samples. `prev` holds the last bytes/timestamp and is updated. */
export function inboundKbps(
  report: { forEach(cb: (v: Record<string, unknown>) => void): void },
  prev: Map<string, { bytes: number; ts: number }>,
): Map<string, number> {
  const out = new Map<string, number>();
  report.forEach((s) => {
    if (s.type !== "inbound-rtp" || (s.kind ?? s.mediaType) !== "video") return;
    const mid = typeof s.mid === "string" ? s.mid : null;
    if (!mid || typeof s.bytesReceived !== "number" || typeof s.timestamp !== "number") return;
    const before = prev.get(mid);
    prev.set(mid, { bytes: s.bytesReceived, ts: s.timestamp });
    if (before && s.timestamp > before.ts && s.bytesReceived >= before.bytes)
      out.set(mid, ((s.bytesReceived - before.bytes) * 8) / (s.timestamp - before.ts));
  });
  return out;
}

/**
 * Decides when a viewer reports a stream that runs above its declared rate: 3 samples in a row above 1.5x, then at most
 * once per track per 5 minutes. Silent in normal use.
 */
export class RateReporter {
  private over = new Map<string, number>();
  private last = new Map<string, number>();
  constructor(
    private samples = 3,
    private cooldownMs = 5 * 60_000,
  ) {}
  feed(key: string, kbps: number, declared: number, now: number): boolean {
    if (!(declared > 0) || kbps <= declared * RATE_REPORT_FACTOR) {
      this.over.delete(key);
      return false;
    }
    const n = (this.over.get(key) ?? 0) + 1;
    this.over.set(key, n);
    if (n < this.samples) return false;
    const at = this.last.get(key);
    if (at !== undefined && now - at < this.cooldownMs) return false;
    this.last.set(key, now);
    this.over.delete(key);
    return true;
  }
  forget(key: string): void {
    this.over.delete(key);
  }
}
