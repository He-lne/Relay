import { createAudioContext, micConstraints, processMic, type ProcessedMic, type VoiceSettings } from "../audio";

// ---- pure helpers (unit tested) ----

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));

/** 0-200 % slider value to a linear gain (0 to 2). */
export const percentToGain = (percent: number) => clamp(percent, 0, 200) / 100;

/** The server meters egress assuming 64 kbps at most, so nothing above that may ever be requested. */
export const MAX_BITRATE_KBPS = 64;
export function bitrateBps(kbps: unknown): number {
  const n = Number(kbps);
  return clamp(Number.isFinite(n) && n > 0 ? n : 32, 8, MAX_BITRATE_KBPS) * 1000;
}

/** RMS level 0..1 from AnalyserNode.getByteTimeDomainData data (128 = silence). */
export function rmsLevel(data: ArrayLike<number>): number {
  if (!data.length) return 0;
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const v = (data[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / data.length);
}

/** Gate/speaking threshold: 0-100 % maps to -70 dB..-20 dB (a linear RMS level). */
export function thresholdToLevel(percent: number): number {
  const db = -70 + clamp(percent, 0, 100) * 0.5;
  return 10 ** (db / 20);
}

/** A level 0..1 shaped for a meter (log-ish so quiet speech still moves the bar). Returns 0..100. */
export function meterPercent(level: number): number {
  if (level <= 0.0005) return 0;
  const db = 20 * Math.log10(level);
  return clamp(((db + 60) / 60) * 100, 0, 100);
}

interface GateState {
  open: boolean;
  /** Last time the level was above the threshold. */
  lastAbove: number;
}

/** Opens at once when the level passes the threshold and closes `holdMs` after it last did. */
export function gateStep(prev: GateState, level: number, threshold: number, now: number, holdMs = 250): GateState {
  if (level >= threshold) return { open: true, lastAbove: now };
  if (prev.open && now - prev.lastAbove <= holdMs) return prev;
  return prev.open ? { open: false, lastAbove: prev.lastAbove } : prev;
}

/** Speaking indicator with a short hold so it does not flicker between syllables. */
const SPEAKING_FLOOR = 0.015;
export function speakingStep(prev: GateState, level: number, now: number, holdMs = 300): GateState {
  return gateStep(prev, level, SPEAKING_FLOOR, now, holdMs);
}

/** setSinkId support on an audio element. */
export const canChooseOutput = () =>
  typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;

export interface DeviceLists {
  inputs: MediaDeviceInfo[];
  outputs: MediaDeviceInfo[];
}
export async function listDevices(): Promise<DeviceLists> {
  try {
    const all = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
    return {
      inputs: all.filter((d) => d.kind === "audioinput"),
      outputs: all.filter((d) => d.kind === "audiooutput"),
    };
  } catch {
    return { inputs: [], outputs: [] };
  }
}

// ---- local microphone chain ----

export interface MicSettings extends VoiceSettings {
  deviceId: string;
  inputVolume: number;
  gateThreshold: number;
}

export async function openMic(s: MicSettings): Promise<MediaStream> {
  const base = micConstraints(s);
  const audio: MediaTrackConstraints = s.deviceId ? { ...base, deviceId: { ideal: s.deviceId } } : base;
  return navigator.mediaDevices.getUserMedia({ audio, video: false });
}

type Timer = ReturnType<typeof setInterval>;
const TICK_MS = 100;

/**
 * mic -> [AI noise suppression] -> input gain -> gate gain -> destination track (what we send).
 * An analyser after the input gain drives the gate, the speaking flag and the meter, on a 100 ms interval
 * (not per frame: speaking state only changes a few times a second).
 */
export class LocalMic {
  readonly track: MediaStreamTrack;
  private processed: ProcessedMic;
  private source: MediaStreamAudioSourceNode;
  private inGain: GainNode;
  private gateGain: GainNode;
  private analyser: AnalyserNode;
  private buf: Uint8Array<ArrayBuffer>;
  private timer: Timer;
  private gate: GateState = { open: true, lastAbove: 0 };
  private speak: GateState = { open: false, lastAbove: 0 };
  private gateOn: boolean;
  private threshold: number;
  private dead = false;
  level = 0;
  speaking = false;
  onChange: ((speaking: boolean, level: number) => void) | null = null;

  private constructor(
    private ctx: AudioContext,
    private raw: MediaStream,
    processed: ProcessedMic,
    s: MicSettings,
  ) {
    this.processed = processed;
    this.gateOn = s.noiseGate;
    this.threshold = thresholdToLevel(s.gateThreshold);
    this.source = ctx.createMediaStreamSource(processed.stream);
    this.inGain = ctx.createGain();
    this.inGain.gain.value = percentToGain(s.inputVolume);
    this.gateGain = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.buf = new Uint8Array(this.analyser.fftSize);
    const dest = ctx.createMediaStreamDestination();
    this.source.connect(this.inGain);
    this.inGain.connect(this.analyser);
    this.inGain.connect(this.gateGain);
    this.gateGain.connect(dest);
    this.track = dest.stream.getAudioTracks()[0];
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** Call inside a click handler so iPhones allow the AudioContext to start. */
  static async create(s: MicSettings, ctx: AudioContext, stream?: MediaStream): Promise<LocalMic> {
    const raw = stream ?? (await openMic(s));
    // Our own gate (with a threshold) replaces the worklet gate, so processMic only does the AI suppression.
    const processed = await processMic(raw, { ...s, noiseGate: false }, ctx);
    return new LocalMic(ctx, raw, processed, s);
  }

  private tick() {
    if (this.dead) return;
    this.analyser.getByteTimeDomainData(this.buf);
    const level = rmsLevel(this.buf);
    const now = performance.now();
    this.level = level;
    if (this.gateOn) {
      const next = gateStep(this.gate, level, this.threshold, now);
      if (next.open !== this.gate.open)
        this.gateGain.gain.setTargetAtTime(next.open ? 1 : 0, this.ctx.currentTime, 0.015);
      this.gate = next;
    }
    const sp = speakingStep(this.speak, level, now);
    const was = this.speaking;
    this.speak = sp;
    this.speaking = sp.open && (!this.gateOn || this.gate.open);
    if (this.speaking !== was) this.onChange?.(this.speaking, level);
  }

  setInputVolume(percent: number) {
    this.inGain.gain.value = percentToGain(percent);
  }
  setGate(on: boolean, thresholdPercent: number) {
    this.gateOn = on;
    this.threshold = thresholdToLevel(thresholdPercent);
    if (!on) {
      this.gate = { open: true, lastAbove: 0 };
      this.gateGain.gain.value = 1;
    }
  }
  /** Mute and push-to-talk: only flips the local track. Nothing goes over the network. */
  setEnabled(on: boolean) {
    this.track.enabled = on;
  }
  get mode() {
    return this.processed.mode;
  }

  stop() {
    this.dead = true;
    clearInterval(this.timer);
    this.processed.dispose();
    for (const n of [this.source, this.inGain, this.gateGain, this.analyser]) {
      try {
        n.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    this.track.stop();
    this.raw.getTracks().forEach((t) => t.stop());
  }
}

// ---- remote playback ----

interface RemoteNode {
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
  analyser: AnalyserNode;
  /** Muted element: keeps Chrome pulling audio from a remote WebRTC stream that only feeds Web Audio. */
  sink: HTMLAudioElement;
  state: GateState;
  volume: number;
  muted: boolean;
}

/**
 * Everyone else: per user stream -> user gain (0 to 2.0, or 0 when muted) -> master gain (output volume, deafen)
 * -> MediaStreamDestination -> an <audio> element, so setSinkId can pick the speakers where supported.
 */
export class Playback {
  readonly ctx: AudioContext;
  private master: GainNode;
  private out: HTMLAudioElement;
  private remotes = new Map<string, RemoteNode>();
  private timer: Timer;
  private outputVolume = 100;
  private deaf = false;
  private lastSpeaking = "";
  private buf = new Uint8Array(512);
  onSpeaking: ((speaking: Record<string, boolean>) => void) | null = null;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    const dest = ctx.createMediaStreamDestination();
    this.master.connect(dest);
    this.out = new Audio();
    this.out.autoplay = true;
    this.out.srcObject = dest.stream;
    void this.out.play().catch(() => {});
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  add(userId: string, stream: MediaStream, volume = 100, muted = false) {
    this.remove(userId);
    const sink = new Audio();
    sink.muted = true;
    sink.srcObject = stream;
    void sink.play().catch(() => {});
    const source = this.ctx.createMediaStreamSource(stream);
    const gain = this.ctx.createGain();
    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    source.connect(gain);
    gain.connect(this.master);
    const node: RemoteNode = { source, gain, analyser, sink, state: { open: false, lastAbove: 0 }, volume, muted };
    this.remotes.set(userId, node);
    this.applyUser(node);
  }

  remove(userId: string) {
    const n = this.remotes.get(userId);
    if (!n) return;
    for (const x of [n.source, n.gain, n.analyser]) {
      try {
        x.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    n.sink.srcObject = null;
    this.remotes.delete(userId);
  }

  private applyUser(n: RemoteNode) {
    n.gain.gain.value = n.muted ? 0 : percentToGain(n.volume);
  }
  setUser(userId: string, volume: number, muted: boolean) {
    const n = this.remotes.get(userId);
    if (!n) return;
    n.volume = volume;
    n.muted = muted;
    this.applyUser(n);
  }
  private applyMaster() {
    this.master.gain.value = this.deaf ? 0 : percentToGain(this.outputVolume);
  }
  setOutputVolume(percent: number) {
    this.outputVolume = percent;
    this.applyMaster();
  }
  setDeafened(on: boolean) {
    this.deaf = on;
    this.applyMaster();
  }
  /** Returns false when the browser cannot choose an output device. */
  async setOutputDevice(deviceId: string): Promise<boolean> {
    const el = this.out as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (!el.setSinkId) return false;
    try {
      await el.setSinkId(deviceId);
      return true;
    } catch {
      return false;
    }
  }

  private tick() {
    const now = performance.now();
    const speaking: Record<string, boolean> = {};
    for (const [id, n] of this.remotes) {
      n.analyser.getByteTimeDomainData(this.buf);
      n.state = speakingStep(n.state, n.muted || this.deaf ? 0 : rmsLevel(this.buf), now);
      if (n.state.open) speaking[id] = true;
    }
    const key = Object.keys(speaking).sort().join(",");
    if (key !== this.lastSpeaking) {
      this.lastSpeaking = key;
      this.onSpeaking?.(speaking);
    }
  }

  stop() {
    clearInterval(this.timer);
    for (const id of this.remotes.keys()) this.remove(id);
    this.out.srcObject = null;
    this.out.pause();
    try {
      this.master.disconnect();
    } catch {
      /* already disconnected */
    }
  }
}

/** Standalone live meter for the mic test in the voice settings. */
export async function startMicTest(s: MicSettings, onLevel: (percent: number) => void): Promise<() => void> {
  // The context is made before the first await (iPhones need that inside the click), so close it if the mic fails.
  const ctx = createAudioContext();
  let stream: MediaStream;
  try {
    stream = await openMic(s);
  } catch (e) {
    void ctx.close().catch(() => {});
    throw e;
  }
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const buf = new Uint8Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getByteTimeDomainData(buf);
    onLevel(meterPercent(rmsLevel(buf) * (s.inputVolume / 100)));
  }, TICK_MS);
  return () => {
    clearInterval(timer);
    source.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => {});
    onLevel(0);
  };
}

export { createAudioContext };
