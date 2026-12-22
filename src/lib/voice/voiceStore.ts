import { useSyncExternalStore } from "react";
import { ApiError } from "../api";
import { guildApi } from "../guilds/guildApi";
import { guildHooks, guildSnapshot, sendVoiceMedia, sendVoiceSelf } from "../guilds/guildStore";
import type { GuildEvent } from "../guilds/socket";
import { deviceProblem } from "../media";
import { settingsStore } from "../settingsStore";
import { createAudioContext, LocalMic, Playback } from "./audioGraph";
import { SfuClient, type Quality, type SfuOptions, type SfuState } from "./sfuClient";
import type { Egress, Participant, VoiceChannels } from "./types";
import { readVoiceSettings } from "./voiceSettings";
import { playVoiceSound } from "./voiceSounds";
import { setGuildVoiceActive } from "../liveActivity";

type VoicePhase = "idle" | "joining" | "connected" | "reconnecting" | "failed";

export interface UserPref {
  volume: number;
  muted: boolean;
}

export interface Announcement {
  seq: number;
  kind: "joined" | "left" | "connected" | "disconnected" | "shareStarted" | "shareStopped" | "cameraOn" | "cameraOff";
  userId?: string;
}

interface VoiceState {
  /** Live participants of every voice channel in the open server (GET state once per connect, then events). */
  channels: VoiceChannels;
  maxParticipants: number;
  phase: VoicePhase;
  /** The channel I am in (or joining). */
  channelId: string | null;
  quality: Quality | null;
  selfMuted: boolean;
  selfDeafened: boolean;
  /** True while the push-to-talk key is held. Never sent anywhere. */
  pttHeld: boolean;
  /** userId -> speaking right now (client side only). */
  speaking: Record<string, boolean>;
  userPrefs: Record<string, UserPref>;
  /** An i18n key for the last problem, or null. */
  error: string | null;
  /** The server answered 503: voice is not configured. */
  notConfigured: boolean;
  announcement: Announcement | null;
  // ---- video (written by videoStore only) ----
  /** Today's egress level; at `warn` publishing falls back to 1080p30, at `critical` no video can be pulled. */
  egress: Egress;
  cameraOn: boolean;
  cameraBusy: boolean;
  /** My live camera track, for the local preview tile. */
  cameraStream: MediaStream | null;
  sharing: "off" | "starting" | "on";
  shareStream: MediaStream | null;
  /** Local camera test before or during the call. */
  preview: MediaStream | null;
  /** Tile keys (`sessionId|camera` or `sessionId|screen`) I am watching (explicit clicks plus auto-watch). */
  watching: Record<string, true>;
  /** Tile key -> its live media (video, plus the share's system audio). Only streams that actually arrived. */
  streams: Record<string, MediaStream>;
  /** Tile key -> its audio is muted for me (local only). */
  streamMuted: Record<string, boolean>;
  /** An i18n key for the last camera/share problem, or null. */
  videoError: string | null;
  /** The 4K confirmation dialog is open. */
  confirm4k: boolean;
}

const initial: VoiceState = {
  channels: {},
  maxParticipants: 10,
  phase: "idle",
  channelId: null,
  quality: null,
  selfMuted: false,
  selfDeafened: false,
  pttHeld: false,
  speaking: {},
  userPrefs: {},
  error: null,
  notConfigured: false,
  announcement: null,
  egress: "ok",
  cameraOn: false,
  cameraBusy: false,
  cameraStream: null,
  sharing: "off",
  shareStream: null,
  preview: null,
  watching: {},
  streams: {},
  streamMuted: {},
  videoError: null,
  confirm4k: false,
};

// ---- pure helpers (unit tested) ----

/** Applies one `voice` event: a person is in at most one channel, `state: null` means they left. */
export function applyVoiceEvent(
  channels: VoiceChannels,
  channelId: string,
  userId: string,
  state: Participant | null,
): VoiceChannels {
  const next: VoiceChannels = {};
  for (const [cid, list] of Object.entries(channels)) {
    const kept = list.filter((p) => p.userId !== userId);
    if (kept.length) next[cid] = kept;
  }
  if (state) {
    const cid = state.channelId || channelId;
    next[cid] = [...(next[cid] ?? []), state].sort(
      (a, b) => a.joinedAt - b.joinedAt || a.userId.localeCompare(b.userId),
    );
  }
  return next;
}

export const findParticipant = (channels: VoiceChannels, userId: string): Participant | null => {
  for (const list of Object.values(channels)) {
    const p = list.find((x) => x.userId === userId);
    if (p) return p;
  }
  return null;
};

/**
 * Session ids to pull: everyone else in my channel who has one and may be heard. The server refuses a whole pull
 * batch that names a server-muted (or no-speak) person, or comes from a server-deafened listener, so they are left out.
 */
export const remoteSessions = (channels: VoiceChannels, channelId: string, meId: string): string[] => {
  const list = channels[channelId] ?? [];
  if (list.some((p) => p.userId === meId && p.srvDeafened)) return [];
  return list.filter((p) => p.userId !== meId && p.sessionId && !p.srvMuted).map((p) => p.sessionId);
};

interface TalkInputs {
  selfMuted: boolean;
  selfDeafened: boolean;
  srvMuted: boolean;
  srvDeafened: boolean;
  pushToTalk: boolean;
  pttHeld: boolean;
}
/** Whether the microphone track should carry sound right now. Push-to-talk only decides this locally. */
export const isTransmitting = (t: TalkInputs): boolean =>
  !t.selfMuted && !t.selfDeafened && !t.srvMuted && !t.srvDeafened && (!t.pushToTalk || t.pttHeld);

/** Maps a failed API call or microphone error to an i18n key. */
export function errorKey(e: unknown): { key: string; notConfigured?: boolean } {
  if (e instanceof ApiError) {
    if (e.status === 503) return { key: "guild.voice.notConfigured", notConfigured: true };
    if (e.status === 409) return { key: "guild.voice.error.full" };
    if (e.status === 403) return { key: "guild.voice.error.forbidden" };
    if (e.status === 429) return { key: "guild.voice.error.paused" };
    return { key: "guild.voice.error.generic" };
  }
  return { key: "guild.voice.error.generic" };
}
const micKey = (e: unknown): string => {
  const p = deviceProblem(e);
  if (p === "blocked") return "guild.voice.error.mic.blocked";
  if (p === "not-found") return "guild.voice.error.mic.notFound";
  if (p === "busy") return "guild.voice.error.mic.busy";
  if (p === "insecure" || p === "unsupported" || p === "in-app") return "guild.voice.error.unsupported";
  return "guild.voice.error.mic.other";
};

// ---- store ----

/** Swappable in tests. */
export const voiceDeps = {
  api: guildApi,
  createContext: createAudioContext,
  createMic: (s: ReturnType<typeof readVoiceSettings>, ctx: AudioContext) => LocalMic.create(s, ctx),
  createPlayback: (ctx: AudioContext) => new Playback(ctx),
  createSfu: (o: SfuOptions) => new SfuClient(o),
  sendSelf: sendVoiceSelf,
  sendMedia: sendVoiceMedia,
  settings: readVoiceSettings,
  playSound: playVoiceSound,
};

let state: VoiceState = { ...initial, userPrefs: loadPrefs() };
const listeners = new Set<() => void>();
const set = (patch: Partial<VoiceState>) => {
  state = { ...state, ...patch };
  setGuildVoiceActive(state.phase !== "idle"); // an update waits while you are in a voice channel
  listeners.forEach((l) => l());
};

export const useVoice = <T>(select: (s: VoiceState) => T): T =>
  useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => select(state),
  );
export const voiceSnapshot = () => state;

/** Test helper: back to the empty state. */
export function resetVoiceForTests(): void {
  teardown(false);
  state = { ...initial, userPrefs: {} };
  listeners.forEach((l) => l());
}

const PREFS_KEY = "relay:voice:users:v1";
const clampVolume = (v: unknown): number => {
  const n = Number(v ?? 100);
  return Number.isFinite(n) ? Math.min(200, Math.max(0, n)) : 100;
};
function loadPrefs(): Record<string, UserPref> {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Record<string, Partial<UserPref>>;
    return Object.fromEntries(
      Object.entries(raw).map(([k, v]) => [k, { volume: clampVolume(v.volume), muted: !!v.muted }]),
    );
  } catch {
    return {};
  }
}
const isDefaultPref = (p: UserPref) => p.volume === 100 && !p.muted;
function savePrefs(prefs: Record<string, UserPref>) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* storage unavailable: the choice lasts for this session */
  }
}

interface Session {
  guildId: string;
  channelId: string;
  sessionId: string;
  ctx: AudioContext;
  mic: LocalMic;
  playback: Playback;
  sfu: SfuClient;
  settingsKey: string;
  unsubscribeSettings: () => void;
}
let session: Session | null = null;
let gen = 0;
let seq = 0;

const announce = (kind: Announcement["kind"], userId?: string) => set({ announcement: { seq: ++seq, kind, userId } });
const meId = () => guildSnapshot().meId;
const myRecord = () => (meId() ? findParticipant(state.channels, meId()!) : null);

/** Extension points for videoStore (it imports this file; this file never imports it). */
export const voiceHooks = {
  /** Every guild-socket event, after the voice store handled it. */
  event: new Set<(guildId: string, e: GuildEvent) => void>(),
  /** The channel lists changed (an event, or a fresh state): re-derive what I watch. */
  channels: new Set<() => void>(),
  /** The call ended (leave, kick, failure, switch): stop camera/share tracks, forget streams. */
  teardown: new Set<() => void>(),
  /** The SFU connected after joining: nothing is published yet. */
  joined: new Set<() => void>(),
  /** Video callbacks handed to every new SfuClient. */
  sfu: {} as Partial<SfuOptions>,
};

/** Internals for videoStore: current call, state writes, announcements. */
export const voiceCore = {
  patch: (p: Partial<VoiceState>) => set(p),
  snap: () => state,
  sfu: () => session?.sfu ?? null,
  call: () =>
    session ? { guildId: session.guildId, channelId: session.channelId, sessionId: session.sessionId } : null,
  me: () => myRecord(),
  meId,
  announce,
};

/** Pushes mute, deafen, server flags and push-to-talk into the local audio chain. Local only: no network. */
function applyLocalAudio(): void {
  const s = session;
  if (!s) return;
  const me = myRecord();
  const prefs = voiceDeps.settings();
  const srvDeaf = !!me?.srvDeafened;
  s.mic.setEnabled(
    isTransmitting({
      selfMuted: state.selfMuted,
      selfDeafened: state.selfDeafened,
      srvMuted: !!me?.srvMuted,
      srvDeafened: srvDeaf,
      pushToTalk: prefs.pushToTalk,
      pttHeld: state.pttHeld,
    }),
  );
  s.playback.setDeafened(state.selfDeafened || srvDeaf);
}

/** sessionId -> userId for everyone seen in this call. A person who left is gone from the channel list before their track closes. */
const sessionUsers = new Map<string, string>();

function syncRemotes(): void {
  const id = meId();
  if (!session || !id) return;
  for (const p of state.channels[session.channelId] ?? []) sessionUsers.set(p.sessionId, p.userId);
  session.sfu.setRemotes(remoteSessions(state.channels, session.channelId, id));
}

function userOfSession(sessionId: string): string | null {
  const list = session ? (state.channels[session.channelId] ?? []) : [];
  return list.find((p) => p.sessionId === sessionId)?.userId ?? sessionUsers.get(sessionId) ?? null;
}

function applySettings(s: Session, now = voiceDeps.settings()): void {
  s.mic.setInputVolume(now.inputVolume);
  s.mic.setGate(now.noiseGate, now.gateThreshold);
  s.playback.setOutputVolume(now.outputVolume);
  void s.playback.setOutputDevice(now.outputDevice);
  void s.sfu.applyBitrate(now.bitrateKbps);
  applyLocalAudio();
}

const settingsSignature = (p: ReturnType<typeof readVoiceSettings>) =>
  [p.deviceId, p.noiseSuppression, p.echoCancellation, p.autoGainControl].join("|");

/** Settings that need a new microphone chain (device, noise suppression, echo, gain) are applied by rebuilding it. */
async function onSettingsChange(): Promise<void> {
  const s = session;
  if (!s) return;
  const now = voiceDeps.settings();
  if (settingsSignature(now) !== s.settingsKey) {
    s.settingsKey = settingsSignature(now);
    try {
      const mic = await voiceDeps.createMic(now, s.ctx);
      if (session !== s) return mic.stop();
      await s.sfu.replaceTrack(mic.track);
      s.mic.stop();
      s.mic = mic;
      wireMic(mic);
    } catch {
      // keep the old microphone running
    }
  }
  applySettings(s, now);
}

function wireMic(mic: LocalMic) {
  mic.onChange = (speaking) => {
    const id = meId();
    if (!id || session?.mic !== mic) return;
    set({ speaking: { ...state.speaking, [id]: speaking && mic.track.enabled } });
  };
}

function teardown(notify: boolean, keepCtx = false): AudioContext | null {
  const s = session;
  session = null;
  gen++;
  if (!s) return null;
  sessionUsers.clear();
  voiceHooks.teardown.forEach((h) => h());
  s.unsubscribeSettings();
  s.sfu.close();
  s.playback.stop();
  s.mic.stop();
  if (!keepCtx) void s.ctx.close().catch(() => {});
  if (notify) void voiceDeps.api.voiceLeave(s.guildId).catch(() => {});
  set({ phase: "idle", channelId: null, quality: null, speaking: {}, pttHeld: false });
  return s.ctx;
}

function sfuState(s: SfuState): void {
  if (!session) return;
  if (s === "connected") {
    if (state.phase !== "connected") {
      set({ phase: "connected", error: null });
      announce("connected");
      if (voiceDeps.settings().joinSounds) voiceDeps.playSound("join");
    }
  } else if (s === "reconnecting") set({ phase: "reconnecting" });
  else if (s === "failed") {
    const guildId = session.guildId;
    teardown(false);
    void voiceDeps.api.voiceLeave(guildId).catch(() => {});
    set({ phase: "failed", error: "guild.voice.failed" });
  }
}

/**
 * Joins a voice channel in the open server. Call it straight from a click: the AudioContext is created before any
 * await so iPhones allow audio. Joining while in another channel leaves that one first.
 */
export async function joinVoice(channelId: string, reuse?: AudioContext): Promise<void> {
  const g = guildSnapshot();
  const guildId = g.activeGuild;
  const uid = g.meId;
  if (!guildId || !uid) return;
  if (session?.channelId === channelId && session.guildId === guildId) return;
  // Switching channels reuses the running AudioContext (a second one per switch would leak, and may start suspended).
  const ctx = reuse ?? session?.ctx ?? voiceDeps.createContext();
  if (session) teardown(true, true);
  const my = ++gen;
  set({ phase: "joining", channelId, error: null, notConfigured: false, speaking: {} });
  const prefs = voiceDeps.settings();
  const dead = (e: unknown, key?: string) => {
    void ctx.close().catch(() => {});
    if (my !== gen) return;
    const k = key ? { key } : errorKey(e);
    set({
      phase: "idle",
      channelId: null,
      error: k.key,
      notConfigured: "notConfigured" in k ? !!k.notConfigured : false,
    });
  };

  let mic: LocalMic;
  try {
    mic = await voiceDeps.createMic(prefs, ctx);
  } catch (e) {
    return dead(e, micKey(e));
  }
  if (my !== gen) {
    mic.stop();
    void ctx.close().catch(() => {});
    return;
  }
  let joined;
  try {
    joined = await voiceDeps.api.voiceJoin(guildId, channelId);
  } catch (e) {
    mic.stop();
    return dead(e);
  }
  if (my !== gen) {
    mic.stop();
    void ctx.close().catch(() => {});
    void voiceDeps.api.voiceLeave(guildId).catch(() => {});
    return;
  }

  const playback = voiceDeps.createPlayback(ctx);
  playback.onSpeaking = (remote) => {
    const id = meId();
    set({ speaking: { ...remote, ...(id && state.speaking[id] ? { [id]: true } : {}) } });
  };
  const { sessionId, token } = joined;
  const sfu = voiceDeps.createSfu({
    tracks: (op, body) => voiceDeps.api.voiceTracks(guildId, { op, channelId, sessionId, token, body }),
    bitrateKbps: prefs.bitrateKbps,
    onRemote: (sid, stream) => {
      const id = userOfSession(sid);
      if (!id || !session) return;
      const pref = state.userPrefs[id] ?? { volume: 100, muted: false };
      session.playback.add(id, stream, pref.volume, pref.muted);
    },
    onRemoteGone: (sid) => {
      const id = userOfSession(sid);
      if (id) session?.playback.remove(id);
    },
    onState: sfuState,
    onQuality: (quality) => set({ quality }),
    ...voiceHooks.sfu,
  });
  const s: Session = {
    guildId,
    channelId,
    sessionId,
    ctx,
    mic,
    playback,
    sfu,
    settingsKey: settingsSignature(prefs),
    unsubscribeSettings: settingsStore().subscribe(() => void onSettingsChange()),
  };
  session = s;
  wireMic(mic);
  // Our own record and everyone already there, before the first pull needs the session -> user mapping.
  let channels = applyVoiceEvent(state.channels, channelId, uid, joined.state);
  for (const p of joined.participants) channels = applyVoiceEvent(channels, channelId, p.userId, p);
  set({ channels, egress: joined.egress ?? "ok" });
  applySettings(s, prefs);
  if (state.selfMuted || state.selfDeafened)
    voiceDeps.sendSelf({ muted: state.selfMuted, deafened: state.selfDeafened });
  try {
    await sfu.start(mic.track);
  } catch (e) {
    if (session === s) {
      teardown(true);
      set({ phase: "idle", error: errorKey(e).key });
    }
    return;
  }
  if (session !== s) return;
  syncRemotes();
  voiceHooks.joined.forEach((h) => h());
  voiceHooks.channels.forEach((h) => h());
}

export function leaveVoice(): void {
  if (!session) return;
  teardown(true);
  announce("disconnected");
  if (voiceDeps.settings().joinSounds) voiceDeps.playSound("leave");
}

export function dismissVoiceError(): void {
  set({ error: null, notConfigured: false });
}

function pushFlags() {
  voiceDeps.sendSelf({ muted: state.selfMuted, deafened: state.selfDeafened });
  applyLocalAudio();
}

export function toggleMute(): void {
  if (state.selfDeafened) {
    // Unmuting while deafened also undeafens, like most voice apps.
    set({ selfMuted: false, selfDeafened: false });
  } else set({ selfMuted: !state.selfMuted });
  if (session) pushFlags();
}

export function toggleDeafen(): void {
  set({ selfDeafened: !state.selfDeafened });
  if (session) pushFlags();
}

/**
 * Push-to-talk. Flips the local microphone track only: it never sends a socket message or HTTP request,
 * because each of those would cost the server a request and a row per key press.
 */
export function setPttHeld(held: boolean): void {
  if (state.pttHeld === held) return;
  set({ pttHeld: held });
  applyLocalAudio();
  const id = meId();
  if (!held && id && state.speaking[id]) set({ speaking: { ...state.speaking, [id]: false } });
}

export function setUserPref(userId: string, patch: Partial<UserPref>): void {
  const cur = state.userPrefs[userId] ?? { volume: 100, muted: false };
  const next = {
    ...cur,
    ...patch,
    volume: Math.min(200, Math.max(0, Math.round((patch.volume ?? cur.volume) / 5) * 5)),
  };
  // Back at the defaults: forget the person, so the stored list only holds real choices.
  const userPrefs = { ...state.userPrefs, [userId]: next };
  if (isDefaultPref(next)) delete userPrefs[userId];
  savePrefs(userPrefs);
  set({ userPrefs });
  session?.playback.setUser(userId, next.volume, next.muted);
}

/** Moderation. Needs muteOthers / deafenOthers / (muteOthers + connect): the server decides, the UI only hides buttons. */
export async function moderateMember(
  userId: string,
  patch: { srvMuted?: boolean; srvDeafened?: boolean; moveTo?: string },
): Promise<void> {
  const guildId = guildSnapshot().activeGuild;
  if (!guildId) return;
  await voiceDeps.api.voiceModerate(guildId, userId, patch);
}

// ---- server wiring ----

async function loadState(guildId: string): Promise<void> {
  try {
    const res = await voiceDeps.api.voiceState(guildId);
    if (guildSnapshot().activeGuild !== guildId) return;
    set({
      channels: res.channels,
      maxParticipants: res.maxParticipants,
      ...(res.egress ? { egress: res.egress } : {}),
    });
    // Events may have been missed while disconnected: line up the pulled tracks with the fresh list.
    syncRemotes();
    applyLocalAudio();
    voiceHooks.channels.forEach((h) => h());
  } catch {
    /* the next (re)connect asks again; there is no polling */
  }
}

function onEvent(guildId: string, e: GuildEvent): void {
  if (e.type === "voice") {
    const before = state.channels;
    const channels = applyVoiceEvent(before, e.channelId, e.userId, e.state);
    set({ channels });
    const id = meId();
    if (session && session.guildId === guildId && e.userId !== id) {
      const was = (before[session.channelId] ?? []).some((p) => p.userId === e.userId);
      const now = (channels[session.channelId] ?? []).some((p) => p.userId === e.userId);
      if (was !== now) {
        announce(now ? "joined" : "left", e.userId);
        if (voiceDeps.settings().joinSounds) voiceDeps.playSound(now ? "join" : "leave");
      }
      syncRemotes();
    }
    if (e.userId === id) applyLocalAudio();
    voiceHooks.channels.forEach((h) => h());
  } else if (e.type === "voice-ended") {
    if (session && session.channelId === e.channelId) {
      teardown(false);
      set({
        error:
          e.reason === "kicked"
            ? "guild.voice.ended.kicked"
            : e.reason === "limit"
              ? "guild.video.ended.limit"
              : "guild.voice.ended.other",
      });
    }
  } else if (e.type === "voice-egress") {
    set({ egress: e.level });
  } else if (e.type === "voice-moved") {
    if (session && (!e.fromChannelId || session.channelId === e.fromChannelId)) {
      // Keep the AudioContext: this is not a click, and a new one could start suspended.
      const ctx = teardown(false, true);
      void joinVoice(e.channelId, ctx ?? undefined);
    }
  }
  voiceHooks.event.forEach((h) => h(guildId, e));
}

guildHooks.event.add(onEvent);
guildHooks.open.add((guildId) => {
  void loadState(guildId);
  // A reconnected socket has forgotten our flags: resend the current ones.
  if (session && session.guildId === guildId)
    voiceDeps.sendSelf({ muted: state.selfMuted, deafened: state.selfDeafened });
});
guildHooks.close.add((guildId) => {
  if (session && session.guildId === guildId) teardown(true);
  else if (!session && state.phase === "joining") {
    // A join still opening the microphone or asking the server: cancel it (it cleans up when it notices).
    gen++;
    set({ phase: "idle", channelId: null });
  }
  set({ channels: {}, error: null, notConfigured: false, egress: "ok" });
});
