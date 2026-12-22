import { deviceProblem } from "../media";
import { settingsStore } from "../settingsStore";
import type { GuildEvent } from "../guilds/socket";
import { voiceCore, voiceDeps, voiceHooks } from "./voiceStore";
import type { Descriptor, Participant } from "./types";
import {
  availableStreams,
  cameraConstraints,
  cameraPlan,
  cameraTrackConstraints,
  displayConstraints,
  displayMediaSupported,
  MAX_REMOTE_VIDEOS,
  mediaErrorKey,
  newTrackName,
  pullErrorKey,
  SCREEN_MAX_KBPS,
  sameMedia,
  screenDescriptors,
  screenPlan,
  splitTileKey,
  tileKey,
  tracksForTile,
  wantedStreams,
} from "./videoConfig";
import { readVideoSettings } from "./voiceSettings";

/**
 * Camera, screenshare and watching, on top of the voice call (voiceStore). Order of events for publishing: declare the
 * stream over the socket FIRST (`voice-media set`, acknowledged by the `voice` event carrying it), THEN push the track.
 * Watching: nothing is pulled until the viewer clicks Watch (or autoWatchStreams is on), at most 6 videos.
 */

/** Swappable in tests. */
export const videoDeps = {
  settings: readVideoSettings,
  getUserMedia: (c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c),
  getDisplayMedia: (c: DisplayMediaStreamOptions) => navigator.mediaDevices.getDisplayMedia(c),
  /** How long to wait for the server to acknowledge a declaration. */
  ackMs: 5000,
};

class DeclareError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

interface CamPub {
  name: string;
  track: MediaStreamTrack;
  stream: MediaStream;
  desc: Descriptor;
  deviceId: string;
}
interface ScrPub {
  name: string;
  audioName?: string;
  tracks: MediaStreamTrack[];
  stream: MediaStream;
  descs: Descriptor[];
  confirmed: boolean;
}
let cam: CamPub | null = null;
let scr: ScrPub | null = null;
let pending: {
  media: Descriptor[];
  resolve: () => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
} | null = null;
let confirmResolver: ((ok: boolean) => void) | null = null;
let unsubscribeSettings: (() => void) | null = null;
const explicit = new Set<string>();
const dismissed = new Set<string>();
/** tile key -> trackName -> the live track (video, and the share's audio). */
const parts = new Map<string, Map<string, MediaStreamTrack>>();
let lastWanted: string | null = null;
let sharers = new Set<string>();

const patch = voiceCore.patch;
const snap = voiceCore.snap;
const stopStream = (s: MediaStream | null | undefined) => s?.getTracks().forEach((t) => t.stop());
const same = <T>(a: Record<string, T>, b: Record<string, T>) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => k in b && a[k] === b[k]);
};

// ---- declaring ----

const currentMedia = (): Descriptor[] => [...(cam ? [cam.desc] : []), ...(scr ? scr.descs : [])];
const exact = (a: readonly Descriptor[] | undefined, b: readonly Descriptor[]) =>
  sameMedia(a, b) && b.every((d) => (a ?? []).some((x) => x.trackName === d.trackName && x.maxKbps === d.maxKbps));

/** Sends the full set of my declared streams (media: [] withdraws) and waits for the server to acknowledge it. */
function declare(media: Descriptor[]): Promise<void> {
  if (exact(voiceCore.me()?.media, media)) return Promise.resolve();
  pending?.resolve(); // a newer declaration replaces an older one
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending?.timer === timer) pending = null;
      reject(new DeclareError("timeout"));
    }, videoDeps.ackMs);
    pending = { media, resolve, reject, timer };
    voiceDeps.sendMedia({ type: "voice-media", op: "set", media });
  });
}
function checkAck() {
  if (pending && sameMedia(voiceCore.me()?.media, pending.media)) {
    clearTimeout(pending.timer);
    const p = pending;
    pending = null;
    p.resolve();
  }
}
function failPending(code: string) {
  if (!pending) return false;
  clearTimeout(pending.timer);
  const p = pending;
  pending = null;
  p.reject(new DeclareError(code));
  return true;
}
const declareKey = (e: unknown) =>
  e instanceof DeclareError ? mediaErrorKey(e.code === "timeout" ? "generic" : e.code) : "guild.video.err.share.other";
const myUser = () => voiceCore.meId() ?? undefined;
const alive = (sessionId: string) => voiceCore.call()?.sessionId === sessionId;

// ---- camera ----

const camKey = (e: unknown): string => {
  const p = deviceProblem(e);
  if (p === "blocked") return "guild.video.err.cam.blocked";
  if (p === "not-found") return "guild.video.err.cam.notFound";
  if (p === "busy") return "guild.video.err.cam.busy";
  if (p === "insecure" || p === "unsupported" || p === "in-app") return "guild.video.err.cam.unsupported";
  return "guild.video.err.cam.other";
};

/** Test the camera before or during the call: a local-only preview, nothing is sent. */
export async function startPreview(): Promise<void> {
  if (snap().preview || cam) return;
  const s = videoDeps.settings();
  try {
    const stream = await videoDeps.getUserMedia(cameraConstraints(cameraPlan(s, snap().egress), s.deviceId));
    if (snap().preview || cam) return stopStream(stream);
    patch({ preview: stream, videoError: null });
  } catch (e) {
    patch({ videoError: camKey(e) });
  }
}
export function stopPreview(): void {
  const p = snap().preview;
  if (!p) return;
  stopStream(p);
  patch({ preview: null });
}

export async function startCamera(): Promise<void> {
  const call = voiceCore.call();
  const st = snap();
  const sfu = voiceCore.sfu();
  if (!call || !sfu || st.phase !== "connected") return void patch({ videoError: "guild.video.err.notInCall" });
  if (st.cameraOn || st.cameraBusy || cam) return;
  patch({ cameraBusy: true, videoError: null });
  const s = videoDeps.settings();
  const plan = cameraPlan(s, st.egress);
  let stream: MediaStream;
  try {
    stream = st.preview ?? (await videoDeps.getUserMedia(cameraConstraints(plan, s.deviceId)));
  } catch (e) {
    return void patch({ cameraBusy: false, videoError: camKey(e) });
  }
  const track = stream.getVideoTracks()[0];
  if (!track || !alive(call.sessionId)) {
    stopStream(stream);
    return void patch({
      cameraBusy: false,
      preview: null,
      ...(track ? {} : { videoError: "guild.video.err.cam.other" }),
    });
  }
  const name = newTrackName("cam");
  const pub: CamPub = {
    name,
    track,
    stream,
    deviceId: s.deviceId,
    desc: { kind: "camera", trackName: name, maxKbps: plan.maxKbps },
  };
  cam = pub;
  try {
    await declare(currentMedia());
    await sfu.publish([
      { track, trackName: name, maxKbps: plan.maxKbps, fps: plan.fps, codec: s.codec, contentHint: "motion" },
    ]);
  } catch (e) {
    if (cam === pub) cam = null;
    stopStream(stream);
    void declare(currentMedia()).catch(() => {});
    return void patch({
      cameraBusy: false,
      cameraOn: false,
      cameraStream: null,
      preview: null,
      videoError: declareKey(e),
    });
  }
  if (cam !== pub || !alive(call.sessionId)) return void (alive(call.sessionId) && patch({ cameraBusy: false }));
  track.onended = () => void stopCamera();
  patch({ cameraBusy: false, cameraOn: true, cameraStream: stream, preview: null });
  voiceCore.announce("cameraOn", myUser());
}

/** Turning the camera off stops the track (the camera light goes out) and closes it on the SFU. */
export async function stopCamera(): Promise<void> {
  const c = cam;
  if (!c) return;
  cam = null;
  c.track.onended = null;
  stopStream(c.stream);
  patch({ cameraOn: false, cameraStream: null });
  voiceCore.announce("cameraOff", myUser());
  await declare(currentMedia()).catch(() => {});
  await voiceCore
    .sfu()
    ?.unpublish([c.name])
    .catch(() => {});
}

export const toggleCamera = (): Promise<void> => (snap().cameraOn ? stopCamera() : startCamera());

// ---- screenshare ----

export function answer4kConfirm(ok: boolean): void {
  const r = confirmResolver;
  confirmResolver = null;
  patch({ confirm4k: false });
  r?.(ok);
}
const ask4k = () =>
  new Promise<boolean>((resolve) => {
    confirmResolver = resolve;
    patch({ confirm4k: true });
  });

/** One share per seat. Needs a click (getDisplayMedia wants a user gesture). */
export async function startShare(): Promise<void> {
  const call = voiceCore.call();
  const sfu = voiceCore.sfu();
  const st = snap();
  if (!call || !sfu || st.phase !== "connected") return void patch({ videoError: "guild.video.err.notInCall" });
  if (st.sharing !== "off" || scr) return;
  if (!displayMediaSupported()) return void patch({ videoError: "guild.video.err.share.unsupported" });
  patch({ sharing: "starting", videoError: null });
  const s = videoDeps.settings();
  const plan = screenPlan(s, st.egress);
  let confirmed = false;
  if (plan.needsConfirm) {
    confirmed = s.confirm4k ? await ask4k() : true;
    if (!confirmed) return void patch({ sharing: "off" });
  }
  let stream: MediaStream;
  try {
    stream = await videoDeps.getDisplayMedia(displayConstraints(plan, s.screenShareAudio));
  } catch (e) {
    // Pressing Cancel in the browser's picker is not an error.
    const name = (e as DOMException | undefined)?.name;
    return void patch({
      sharing: "off",
      ...(name === "NotAllowedError" || name === "AbortError" ? {} : { videoError: "guild.video.err.share.other" }),
    });
  }
  const video = stream.getVideoTracks()[0];
  const audio = s.screenShareAudio ? stream.getAudioTracks()[0] : undefined;
  if (!video || !alive(call.sessionId)) {
    stopStream(stream);
    return void patch({ sharing: "off", ...(video ? {} : { videoError: "guild.video.err.share.other" }) });
  }
  if (!audio) stream.getAudioTracks().forEach((t) => t.stop());
  const names = { screen: newTrackName("scr"), audio: newTrackName("scra") };
  const descs = screenDescriptors(plan, names, !!audio, confirmed);
  const pub: ScrPub = {
    name: names.screen,
    audioName: audio ? names.audio : undefined,
    tracks: [video, ...(audio ? [audio] : [])],
    stream,
    descs,
    confirmed,
  };
  scr = pub;
  try {
    await declare(currentMedia());
    await sfu.publish([
      {
        track: video,
        trackName: names.screen,
        maxKbps: plan.maxKbps,
        fps: plan.fps,
        codec: s.codec,
        contentHint: s.screenContentHint,
      },
      ...(audio ? [{ track: audio, trackName: names.audio, maxKbps: 64 }] : []),
    ]);
  } catch (e) {
    if (scr === pub) scr = null;
    stopStream(stream);
    void declare(currentMedia()).catch(() => {});
    return void patch({ sharing: "off", shareStream: null, videoError: declareKey(e) });
  }
  if (scr !== pub || !alive(call.sessionId)) return;
  // The browser's own "Stop sharing" button ends the track: withdraw the descriptors.
  video.onended = () => void stopShare();
  patch({ sharing: "on", shareStream: stream });
  voiceCore.announce("shareStarted", myUser());
}

export async function stopShare(): Promise<void> {
  const p = scr;
  if (!p) return void (snap().sharing === "starting" && confirmResolver && answer4kConfirm(false));
  scr = null;
  p.tracks.forEach((t) => (t.onended = null));
  stopStream(p.stream);
  patch({ sharing: "off", shareStream: null });
  voiceCore.announce("shareStopped", myUser());
  await declare(currentMedia()).catch(() => {});
  await voiceCore
    .sfu()
    ?.unpublish([p.name, ...(p.audioName ? [p.audioName] : [])])
    .catch(() => {});
}

// ---- changing quality while live (settings change, egress warn) ----

async function reapply(): Promise<void> {
  const sfu = voiceCore.sfu();
  const st = snap();
  if (!sfu) return;
  const s = videoDeps.settings();
  if (cam) {
    const c = cam;
    const plan = cameraPlan(s, st.egress);
    try {
      if (s.deviceId !== c.deviceId) {
        const next = await videoDeps.getUserMedia(cameraConstraints(plan, s.deviceId));
        const track = next.getVideoTracks()[0];
        if (track && cam === c) {
          try {
            await sfu.replacePublished(c.name, track);
          } catch (e) {
            stopStream(next); // the old camera keeps running; do not leave the new one lit
            throw e;
          }
          c.track.onended = null;
          stopStream(c.stream);
          c.track = track;
          c.stream = next;
          c.deviceId = s.deviceId;
          track.onended = () => void stopCamera();
          patch({ cameraStream: next });
        } else stopStream(next);
      } else await c.track.applyConstraints?.(cameraTrackConstraints(plan));
      if (cam === c && plan.maxKbps !== c.desc.maxKbps) {
        c.desc = { ...c.desc, maxKbps: plan.maxKbps };
        await declare(currentMedia());
      }
      await sfu.setPublishedParams(c.name, plan.maxKbps, plan.fps);
    } catch {
      /* keep the running camera as it is */
    }
  }
  if (scr) {
    const p = scr;
    // Live changes never raise a share past 12000 kbps: that needs the confirmation, which only a new share asks for.
    const plan = screenPlan(s, st.egress);
    const maxKbps = p.confirmed ? plan.maxKbps : Math.min(plan.maxKbps, SCREEN_MAX_KBPS);
    try {
      await p.tracks[0].applyConstraints?.({
        width: { ideal: plan.width },
        height: { ideal: plan.height },
        frameRate: { ideal: plan.fps, max: plan.fps },
      });
      if (p.descs[0].maxKbps !== maxKbps && scr === p) {
        p.descs = p.descs.map((d) => (d.kind === "screen" ? { ...d, maxKbps } : d));
        await declare(currentMedia());
      }
      await sfu.setPublishedParams(p.name, maxKbps, plan.fps);
    } catch {
      /* keep the running share as it is */
    }
  }
}

// ---- watching ----

const sessionList = (): Participant[] => {
  const call = voiceCore.call();
  return call ? (snap().channels[call.channelId] ?? []) : [];
};

/** Derives what I watch from the explicit clicks, autoWatchStreams and the egress level, and tells the SFU client. */
function syncVideo(): void {
  const call = voiceCore.call();
  const sfu = voiceCore.sfu();
  if (!call || !sfu) return;
  const st = snap();
  const list = sessionList();
  const available = availableStreams(list, call.sessionId);
  const present = new Set(list.map((p) => p.sessionId));
  for (const k of explicit) if (!present.has(splitTileKey(k).sessionId)) explicit.delete(k);
  for (const k of dismissed) if (!available.includes(k)) dismissed.delete(k);
  const me = voiceCore.me();
  const wanted = wantedStreams({
    explicit,
    dismissed,
    available,
    autoWatch: videoDeps.settings().autoWatch,
    egress: st.egress,
    deafened: st.selfDeafened || !!me?.srvDeafened,
  });
  const watching = Object.fromEntries(wanted.map((k) => [k, true as const]));
  const streams = Object.fromEntries(Object.entries(st.streams).filter(([k]) => watching[k]));
  for (const k of parts.keys()) if (!watching[k]) parts.delete(k);
  if (!same(watching, st.watching) || !same(streams, st.streams)) patch({ watching, streams });
  const tracks = wanted.flatMap((k) => {
    const { sessionId, kind } = splitTileKey(k);
    return tracksForTile(
      list.find((p) => p.sessionId === sessionId),
      kind,
    );
  });
  const sig = tracks.map((t) => `${t.sessionId}|${t.trackName}`).join(",");
  if (sig !== lastWanted) {
    lastWanted = sig;
    sfu.setVideos(tracks);
  }
  // Tell a screen reader when someone else starts or stops sharing.
  const now = new Set(available.filter((k) => k.endsWith("|screen")).map((k) => splitTileKey(k).sessionId));
  for (const sid of now)
    if (!sharers.has(sid)) voiceCore.announce("shareStarted", list.find((p) => p.sessionId === sid)?.userId);
  for (const sid of sharers)
    if (!now.has(sid)) voiceCore.announce("shareStopped", list.find((p) => p.sessionId === sid)?.userId);
  sharers = now;
}

export function watchStream(sessionId: string, kind: "camera" | "screen"): void {
  const st = snap();
  const key = tileKey(sessionId, kind);
  if (st.egress === "critical" || st.egress === "full") return void patch({ videoError: "guild.video.egress.noVideo" });
  if (!st.watching[key] && Object.keys(st.watching).length >= MAX_REMOTE_VIDEOS)
    return void patch({ videoError: pullErrorKey("too_many_videos") });
  dismissed.delete(key);
  explicit.add(key);
  patch({ videoError: null });
  syncVideo();
}

export function unwatchStream(sessionId: string, kind: "camera" | "screen"): void {
  const key = tileKey(sessionId, kind);
  explicit.delete(key);
  dismissed.add(key);
  syncVideo();
}

export function setStreamMuted(key: string, muted: boolean): void {
  patch({ streamMuted: { ...snap().streamMuted, [key]: muted } });
}
export function dismissVideoError(): void {
  patch({ videoError: null });
}

const tileOf = (sessionId: string, trackName: string): { key: string; descKind: Descriptor["kind"] } | null => {
  const p = sessionList().find((x) => x.sessionId === sessionId);
  const d = p?.media?.find((m) => m.trackName === trackName);
  if (!d) return null;
  return { key: tileKey(sessionId, d.kind === "camera" ? "camera" : "screen"), descKind: d.kind };
};

function rebuild(key: string) {
  const t = parts.get(key);
  const streams = { ...snap().streams };
  if (!t || ![...t.values()].some((x) => x.kind === "video")) delete streams[key];
  else streams[key] = new MediaStream([...t.values()]);
  patch({ streams });
}

voiceHooks.sfu = {
  onRemoteVideo: (sessionId, trackName, stream, kind) => {
    const tile = tileOf(sessionId, trackName);
    if (!tile) return;
    const track = (kind === "video" ? stream.getVideoTracks()[0] : stream.getAudioTracks()[0]) ?? stream.getTracks()[0];
    if (!track) return;
    const m = parts.get(tile.key) ?? new Map<string, MediaStreamTrack>();
    m.set(trackName, track);
    parts.set(tile.key, m);
    rebuild(tile.key);
  },
  onVideoGone: (_sessionId, trackName) => {
    for (const [key, m] of parts) {
      if (!m.delete(trackName)) continue;
      if (!m.size) parts.delete(key);
      rebuild(key);
    }
  },
  onVideoError: (code, tracks) => {
    for (const t of tracks) {
      const tile = tileOf(t.sessionId, t.trackName);
      if (tile) {
        explicit.delete(tile.key);
        dismissed.add(tile.key);
      }
    }
    patch({ videoError: pullErrorKey(code) });
    lastWanted = null;
    syncVideo();
  },
  onRateReport: (sessionId, trackName, kbps) =>
    voiceDeps.sendMedia({ type: "voice-media", op: "rate-report", sessionId, trackName, kbps }),
  declaredKbps: (sessionId, trackName) =>
    sessionList()
      .find((p) => p.sessionId === sessionId)
      ?.media?.find((m) => m.trackName === trackName)?.maxKbps,
};

const closedKey = {
  limit: "guild.video.closed.limit",
  permission: "guild.video.closed.permission",
  anomaly: "guild.video.closed.anomaly",
} as const;

function onEvent(_guildId: string, e: GuildEvent): void {
  if (e.type === "voice-media-error") {
    if (!failPending(e.code)) patch({ videoError: mediaErrorKey(e.code) });
  } else if (e.type === "voice-pull-closed") {
    const tile = tileOf(e.sessionId, e.trackName);
    voiceCore.sfu()?.dropVideo(e.sessionId, e.trackName);
    if (tile && e.reason !== "withdrawn") {
      explicit.delete(tile.key);
      dismissed.add(tile.key);
    }
    if (e.reason !== "withdrawn") patch({ videoError: closedKey[e.reason] ?? null });
    lastWanted = null;
    syncVideo();
  } else if (e.type === "voice-egress") {
    // `set` already stored the level (voiceStore). warn: lower what I send. critical: nothing can be pulled any more.
    lastWanted = null;
    syncVideo();
    if (e.level === "warn") void reapply();
    // Nobody can pull video any more: do not keep a camera light on or a screen captured for nobody.
    if (e.level === "critical" || e.level === "full") {
      if (cam || scr) patch({ videoError: "guild.video.egress.noVideo" });
      void stopCamera();
      void stopShare();
    }
  }
}

voiceHooks.event.add(onEvent);
voiceHooks.channels.add(() => {
  checkAck();
  syncVideo();
});
voiceHooks.joined.add(() => {
  unsubscribeSettings?.();
  unsubscribeSettings = settingsStore().subscribe(() => {
    syncVideo();
    void reapply();
  });
  if (snap().egress === "warn") void reapply();
  // Streams already running when I joined are not announced as "started".
  const call = voiceCore.call();
  if (call)
    sharers = new Set(
      availableStreams(sessionList(), call.sessionId)
        .filter((k) => k.endsWith("|screen"))
        .map((k) => splitTileKey(k).sessionId),
    );
});
voiceHooks.teardown.add(() => {
  unsubscribeSettings?.();
  unsubscribeSettings = null;
  if (cam) {
    cam.track.onended = null;
    stopStream(cam.stream);
  }
  if (scr) {
    scr.tracks.forEach((t) => (t.onended = null));
    stopStream(scr.stream);
  }
  cam = null;
  scr = null;
  failPending("not_in_call");
  confirmResolver?.(false);
  confirmResolver = null;
  explicit.clear();
  dismissed.clear();
  parts.clear();
  lastWanted = null;
  sharers = new Set();
  patch({
    cameraOn: false,
    cameraBusy: false,
    cameraStream: null,
    sharing: "off",
    shareStream: null,
    watching: {},
    streams: {},
    streamMuted: {},
    confirm4k: false,
    egress: "ok",
  });
});

/** Test helper. */
export function resetVideoForTests(): void {
  stopStream(snap().preview);
  patch({ preview: null, videoError: null });
  explicit.clear();
  dismissed.clear();
  parts.clear();
  lastWanted = null;
  sharers = new Set();
}
