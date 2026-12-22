import { bitrateBps } from "./audioGraph";
import type { SfuResponse, TrackRequest } from "./types";

/**
 * Client side of the Cloudflare Realtime (SFU) flow, through the Worker's /voice/tracks proxy:
 *  1. push: one sendonly audio transceiver, our offer goes in `tracks/new`, the SFU's answer is applied;
 *  2. pull: ALL missing remote tracks in ONE `tracks/new` call (batched, debounced); the SFU answers with an offer,
 *     we answer it through `renegotiate`;
 *  3. when people leave, their tracks are closed in one `close` call.
 * Every negotiation runs one at a time. UNVERIFIED against the real SFU (see docs/BLOCKED.md).
 */

export type SfuState = "connecting" | "connected" | "reconnecting" | "failed";
export type Quality = "good" | "fair" | "poor";

export type TracksCall = (op: "new" | "renegotiate" | "close", body: unknown) => Promise<SfuResponse>;

export interface SfuOptions {
  tracks: TracksCall;
  onRemote(sessionId: string, stream: MediaStream): void;
  onRemoteGone(sessionId: string): void;
  onState(state: SfuState): void;
  onQuality?(q: Quality | null): void;
  bitrateKbps?: number;
  createPc?: () => RTCPeerConnection;
  /** Wait before batching pulls, so a burst of joins is one call. */
  debounceMs?: number;
  /** ICE restart delays; its length is the hard cap of attempts before giving up. */
  backoffMs?: number[];
  /** A pull of a track that is not published yet is retried this many times. */
  pullRetries?: number;
  pullRetryMs?: number;
  /** How long "disconnected" may last before we treat it as lost. */
  disconnectGraceMs?: number;
  statsEveryMs?: number;
}

const TRACK = "audio";
const ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.cloudflare.com:3478" }];

/** Pure: a quality label from round trip time (ms) and packet loss (percent). */
export function qualityFromStats(rttMs: number | null, lossPct: number | null): Quality | null {
  if (rttMs === null && lossPct === null) return null;
  const rtt = rttMs ?? 0;
  const loss = lossPct ?? 0;
  if (rtt > 400 || loss > 8) return "poor";
  if (rtt > 150 || loss > 2) return "fair";
  return "good";
}

/** Pure: reads rtt and loss out of an RTCStatsReport (or any Map-like of stats). */
export function readStats(report: { forEach(cb: (v: Record<string, unknown>) => void): void }): {
  rttMs: number | null;
  lossPct: number | null;
} {
  let rttMs: number | null = null;
  let lossPct: number | null = null;
  report.forEach((s) => {
    if (
      s.type === "candidate-pair" &&
      (s.nominated || s.state === "succeeded") &&
      typeof s.currentRoundTripTime === "number"
    )
      rttMs = s.currentRoundTripTime * 1000;
    else if (s.type === "remote-inbound-rtp" && typeof s.fractionLost === "number")
      lossPct = Math.max(lossPct ?? 0, s.fractionLost * 100);
    else if (s.type === "inbound-rtp" && typeof s.packetsLost === "number" && typeof s.packetsReceived === "number") {
      const total = s.packetsLost + s.packetsReceived;
      if (total > 50) lossPct = Math.max(lossPct ?? 0, (s.packetsLost / total) * 100);
    }
  });
  return { rttMs, lossPct };
}

export class SfuClient {
  private pc: RTCPeerConnection | null = null;
  private sender: RTCRtpSender | null = null;
  private closed = false;
  private queue: Promise<void> = Promise.resolve();
  private desired = new Set<string>();
  /** sessionId -> mid of the transceiver that carries it. */
  private pulled = new Map<string, string>();
  private midToSession = new Map<string, string>();
  private failures = new Map<string, number>();
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private iceTimer: ReturnType<typeof setTimeout> | undefined;
  private graceTimer: ReturnType<typeof setTimeout> | undefined;
  private statsTimer: ReturnType<typeof setInterval> | undefined;
  private retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private attempts = 0;
  private state: SfuState = "connecting";
  private readonly o: Required<
    Pick<SfuOptions, "debounceMs" | "backoffMs" | "pullRetries" | "pullRetryMs" | "disconnectGraceMs" | "statsEveryMs">
  > &
    SfuOptions;

  constructor(opts: SfuOptions) {
    this.o = {
      debounceMs: 200,
      backoffMs: [1000, 2000, 4000, 8000, 15000],
      pullRetries: 3,
      pullRetryMs: 1500,
      disconnectGraceMs: 3000,
      statsEveryMs: 5000,
      ...opts,
    };
  }

  /** Pushes the microphone track. Rejects if the SFU refuses it. */
  async start(track: MediaStreamTrack): Promise<void> {
    const pc = (
      this.o.createPc ?? (() => new RTCPeerConnection({ iceServers: ICE_SERVERS, bundlePolicy: "max-bundle" }))
    )();
    this.pc = pc;
    pc.ontrack = (ev) => this.onTrack(ev);
    pc.onconnectionstatechange = () => this.onConnection();
    const tx = pc.addTransceiver(track, { direction: "sendonly" });
    this.sender = tx.sender;
    await this.applyBitrate();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const res = await this.o.tracks("new", {
      sessionDescription: { type: "offer", sdp: offer.sdp ?? pc.localDescription?.sdp ?? "" },
      tracks: [{ location: "local", mid: tx.mid ?? "0", trackName: TRACK } satisfies TrackRequest],
    });
    this.assertOk(res);
    if (res.tracks?.[0]?.errorCode) throw new Error(`sfu: ${res.tracks[0].errorCode}`);
    if (!res.sessionDescription || res.sessionDescription.type !== "answer") throw new Error("sfu: no answer");
    await pc.setRemoteDescription(res.sessionDescription);
    if (this.closed) return;
    if (pc.connectionState === "connected") this.onConnection();
  }

  /** Sets who we should be hearing. Pulls and closes are batched. */
  setRemotes(sessionIds: Iterable<string>): void {
    if (this.closed) return;
    this.desired = new Set(sessionIds);
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.enqueue(() => this.reconcile()), this.o.debounceMs);
  }

  async replaceTrack(track: MediaStreamTrack): Promise<void> {
    await this.sender?.replaceTrack(track);
  }

  async applyBitrate(kbps = this.o.bitrateKbps): Promise<void> {
    const sender = this.sender;
    if (!sender?.getParameters || !sender.setParameters) return;
    try {
      const p = sender.getParameters();
      p.encodings = p.encodings?.length ? p.encodings : [{}];
      p.encodings[0].maxBitrate = bitrateBps(kbps);
      await sender.setParameters(p);
    } catch {
      /* the browser keeps its default bitrate */
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.debounce);
    clearTimeout(this.iceTimer);
    clearTimeout(this.graceTimer);
    clearInterval(this.statsTimer);
    this.retryTimers.forEach(clearTimeout);
    this.retryTimers.clear();
    const pc = this.pc;
    this.pc = null;
    if (pc) {
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        /* already closed */
      }
    }
    this.pulled.clear();
    this.midToSession.clear();
  }

  // ---- negotiation ----

  private assertOk(res: SfuResponse) {
    if (res.errorCode) throw new Error(`sfu: ${res.errorCode}`);
  }

  private enqueue(fn: () => Promise<void>) {
    this.queue = this.queue.then(async () => {
      if (this.closed) return;
      try {
        await fn();
      } catch {
        // A failed negotiation is retried by the next change or ICE check; never throw into the chain.
      }
    });
  }

  private async reconcile(): Promise<void> {
    const pc = this.pc;
    if (!pc || this.closed) return;
    const gone = [...this.pulled.keys()].filter((s) => !this.desired.has(s));
    if (gone.length) await this.closeTracks(gone);
    const want = [...this.desired].filter(
      (s) => !this.pulled.has(s) && (this.failures.get(s) ?? 0) <= this.o.pullRetries,
    );
    if (want.length) await this.pull(want);
  }

  private async pull(ids: string[]): Promise<void> {
    const pc = this.pc!;
    const res = await this.o.tracks("new", {
      tracks: ids.map((sessionId) => ({ location: "remote", sessionId, trackName: TRACK }) satisfies TrackRequest),
    });
    this.assertOk(res);
    if (this.closed) return;
    const retry: string[] = [];
    for (const t of res.tracks ?? []) {
      const sid = t.sessionId;
      if (!sid || !ids.includes(sid)) continue;
      if (t.errorCode || !t.mid) {
        retry.push(sid);
        continue;
      }
      this.pulled.set(sid, t.mid);
      this.midToSession.set(t.mid, sid);
      this.failures.delete(sid);
    }
    // The SFU may omit entries it could not pull at all.
    for (const sid of ids) if (!this.pulled.has(sid) && !retry.includes(sid)) retry.push(sid);
    if (res.sessionDescription?.type === "offer") await this.answer(pc, res.sessionDescription);
    for (const sid of retry) this.scheduleRetry(sid);
  }

  /** A track that is not published yet (the person just joined) is tried again a few times, then left alone. */
  private scheduleRetry(sid: string) {
    const n = (this.failures.get(sid) ?? 0) + 1;
    this.failures.set(sid, n);
    if (n > this.o.pullRetries) return;
    const timer = setTimeout(() => {
      this.retryTimers.delete(timer);
      if (this.desired.has(sid)) this.enqueue(() => this.reconcile());
    }, this.o.pullRetryMs * n);
    this.retryTimers.add(timer);
  }

  private async answer(pc: RTCPeerConnection, offer: RTCSessionDescriptionInit) {
    await pc.setRemoteDescription(offer);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    const res = await this.o.tracks("renegotiate", {
      sessionDescription: { type: "answer", sdp: answer.sdp ?? pc.localDescription?.sdp ?? "" },
    });
    this.assertOk(res);
  }

  private async closeTracks(ids: string[]): Promise<void> {
    const pc = this.pc!;
    const mids = ids.map((s) => this.pulled.get(s)).filter((m): m is string => !!m);
    for (const id of ids) {
      const mid = this.pulled.get(id);
      this.pulled.delete(id);
      if (mid) this.midToSession.delete(mid);
      this.failures.delete(id);
      this.o.onRemoteGone(id);
    }
    if (!mids.length) return;
    const res = await this.o.tracks("close", { tracks: mids.map((mid) => ({ mid })) });
    this.assertOk(res);
    if (res.sessionDescription?.type === "offer" && !this.closed) await this.answer(pc, res.sessionDescription);
  }

  private onTrack(ev: RTCTrackEvent) {
    const mid = ev.transceiver?.mid;
    const sid = mid ? this.midToSession.get(mid) : undefined;
    if (!sid || ev.track.kind !== "audio") return;
    this.o.onRemote(sid, ev.streams[0] ?? new MediaStream([ev.track]));
  }

  // ---- connection health ----

  private setState(s: SfuState) {
    if (this.state === s || this.closed) return;
    this.state = s;
    this.o.onState(s);
  }

  private onConnection() {
    const pc = this.pc;
    if (!pc || this.closed) return;
    const st = pc.connectionState;
    if (st === "connected") {
      clearTimeout(this.iceTimer);
      clearTimeout(this.graceTimer);
      this.attempts = 0;
      this.setState("connected");
      this.startStats();
    } else if (st === "disconnected") {
      clearTimeout(this.graceTimer);
      this.graceTimer = setTimeout(() => this.restart(), this.o.disconnectGraceMs);
    } else if (st === "failed") {
      this.restart();
    }
  }

  /** Capped, backed-off ICE restarts. After the last one the client reports "failed" and stops retrying by itself. */
  private restart() {
    const pc = this.pc;
    if (!pc || this.closed || pc.connectionState === "connected") return;
    clearTimeout(this.iceTimer);
    if (this.attempts >= this.o.backoffMs.length) {
      clearInterval(this.statsTimer);
      this.o.onQuality?.(null);
      this.setState("failed");
      return;
    }
    const delay = this.o.backoffMs[this.attempts++];
    this.setState("reconnecting");
    try {
      pc.restartIce?.();
    } catch {
      /* not supported: the next check gives up */
    }
    this.iceTimer = setTimeout(() => this.restart(), delay);
  }

  private startStats() {
    clearInterval(this.statsTimer);
    if (!this.o.onQuality) return;
    this.statsTimer = setInterval(() => {
      const pc = this.pc;
      if (!pc?.getStats) return;
      pc.getStats()
        .then((r) => {
          const { rttMs, lossPct } = readStats(r as unknown as Parameters<typeof readStats>[0]);
          if (!this.closed) this.o.onQuality?.(qualityFromStats(rttMs, lossPct));
        })
        .catch(() => {});
    }, this.o.statsEveryMs);
  }
}
