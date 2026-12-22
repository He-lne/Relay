import { settingsStore } from "../settingsStore";
import { bitrateBps } from "./audioGraph";
import type { SfuResponse, TrackRequest } from "./types";
import { inboundKbps, MAX_PULL_BATCH, orderCodecs, RateReporter, type CodecPref } from "./videoConfig";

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

type TracksCall = (op: "new" | "renegotiate" | "close", body: unknown) => Promise<SfuResponse>;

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
  // ---- video (all optional: audio-only callers and tests ignore them) ----
  /** A pulled camera/screen/screen-audio track arrived. */
  onRemoteVideo?(sessionId: string, trackName: string, stream: MediaStream, kind: "video" | "audio"): void;
  /** A video pull ended (unwatch, publisher left, forced close). */
  onVideoGone?(sessionId: string, trackName: string): void;
  /** A video pull was refused or failed for good: `code` is the server's `code` (or "network"/"unavailable"). */
  onVideoError?(code: string, tracks: { sessionId: string; trackName: string }[]): void;
  /** Inbound rate stayed above 1.5x the declared rate (a viewer-side anomaly report). */
  onRateReport?(sessionId: string, trackName: string, kbps: number): void;
  /** Declared maxKbps of a pulled track, for the rate check. */
  declaredKbps?(sessionId: string, trackName: string): number | undefined;
  /** The browser's sender video codecs (default RTCRtpSender.getCapabilities("video")). */
  getCodecs?: () => { mimeType: string }[] | undefined;
  /** Wait before batching video pulls/closes (Watch and Unwatch are human clicks, 300-500 ms). */
  videoDebounceMs?: number;
}

/** What to publish next to the mic. */
export interface PublishItem {
  track: MediaStreamTrack;
  trackName: string;
  maxKbps: number;
  fps?: number;
  codec?: CodecPref;
  contentHint?: string;
}

interface Published {
  tx: RTCRtpTransceiver;
  mid: string;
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

const vKey = (sessionId: string, trackName: string) => `${sessionId}|${trackName}`;
const splitVKey = (key: string) => {
  const i = key.indexOf("|");
  return { sessionId: key.slice(0, i), trackName: key.slice(i + 1) };
};

/** lowPowerMode (device setting): sample connection stats a third as often. */
const LOW_POWER_STATS_MS = 15000;
const lowPower = (): boolean => settingsStore().resolved().lowPowerMode?.value === true;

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
  // video pulls, keyed `${sessionId}|${trackName}`
  private desiredVideo = new Map<string, { sessionId: string; trackName: string }>();
  private pulledVideo = new Map<string, string>();
  private midToVideo = new Map<string, string>();
  private videoFailures = new Map<string, number>();
  private videoDebounce: ReturnType<typeof setTimeout> | undefined;
  private published = new Map<string, Published>();
  private prevBytes = new Map<string, { bytes: number; ts: number }>();
  private reporter = new RateReporter();
  private attempts = 0;
  private state: SfuState = "connecting";
  private readonly o: Required<
    Pick<
      SfuOptions,
      | "debounceMs"
      | "backoffMs"
      | "pullRetries"
      | "pullRetryMs"
      | "disconnectGraceMs"
      | "statsEveryMs"
      | "videoDebounceMs"
    >
  > &
    SfuOptions;

  constructor(opts: SfuOptions) {
    this.o = {
      debounceMs: 200,
      backoffMs: [1000, 2000, 4000, 8000, 15000],
      pullRetries: 3,
      pullRetryMs: 1500,
      disconnectGraceMs: 3000,
      statsEveryMs: lowPower() ? LOW_POWER_STATS_MS : 5000,
      videoDebounceMs: 400,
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

  /**
   * Sets which video tracks I watch (a pull is paid for in egress, so only what the viewer asked for). Batched: a burst of
   * Watch/Unwatch clicks is one close call and one pull call (chunks of 20, one after the other).
   */
  setVideos(list: Iterable<{ sessionId: string; trackName: string }>): void {
    if (this.closed) return;
    this.desiredVideo = new Map([...list].map((t) => [vKey(t.sessionId, t.trackName), t]));
    clearTimeout(this.videoDebounce);
    this.videoDebounce = setTimeout(() => this.enqueue(() => this.reconcile()), this.o.videoDebounceMs);
  }

  /** The server already closed this pull (voice-pull-closed): forget it and renegotiate, best effort. */
  dropVideo(sessionId: string, trackName: string): void {
    const key = vKey(sessionId, trackName);
    this.desiredVideo.delete(key);
    const mid = this.pulledVideo.get(key);
    if (!mid) return;
    this.forgetVideo(key);
    this.enqueue(async () => {
      const pc = this.pc;
      if (!pc) return;
      const res = await this.o.tracks("close", { tracks: [{ mid }] });
      if (res.sessionDescription?.type === "offer" && !this.closed) await this.answer(pc, res.sessionDescription);
    });
  }

  /**
   * Publishes camera/screen tracks. The caller declares them over the socket FIRST. One `new` call carries all of them
   * (screen plus its audio is one call). Rejects if the SFU refuses; nothing stays half published.
   */
  publish(items: PublishItem[]): Promise<void> {
    return this.exclusive(async () => {
      const pc = this.pc;
      if (!pc || this.closed) throw new Error("sfu: closed");
      const txs: RTCRtpTransceiver[] = [];
      try {
        for (const it of items) {
          const tx = pc.addTransceiver(it.track, { direction: "sendonly" });
          txs.push(tx);
          if (it.track.kind === "video") this.preferCodecs(tx, it.codec ?? "auto");
          if ("contentHint" in it.track && it.contentHint)
            (it.track as { contentHint: string }).contentHint = it.contentHint;
          await this.setSenderParams(tx.sender, it.maxKbps, it.fps);
        }
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const res = await this.o.tracks("new", {
          sessionDescription: { type: "offer", sdp: offer.sdp ?? pc.localDescription?.sdp ?? "" },
          tracks: items.map(
            (it, i) =>
              ({ location: "local", mid: txs[i].mid ?? String(i), trackName: it.trackName }) satisfies TrackRequest,
          ),
        });
        this.assertOk(res);
        const bad = res.tracks?.find((t) => t.errorCode);
        if (bad) throw new Error(`sfu: ${bad.errorCode}`);
        if (!res.sessionDescription || res.sessionDescription.type !== "answer") throw new Error("sfu: no answer");
        await pc.setRemoteDescription(res.sessionDescription);
        items.forEach((it, i) => this.published.set(it.trackName, { tx: txs[i], mid: txs[i].mid ?? String(i) }));
      } catch (e) {
        await this.rollback(pc);
        for (const tx of txs) this.stopTx(tx);
        throw e;
      }
    });
  }

  /** Stops publishing: stopping the track alone does not tell the SFU, so the transceivers are closed by mid. */
  unpublish(trackNames: string[]): Promise<void> {
    return this.exclusive(async () => {
      const pc = this.pc;
      const items = trackNames.map((n) => [n, this.published.get(n)] as const).filter(([, p]) => !!p);
      for (const [n] of items) this.published.delete(n);
      if (!pc || this.closed || !items.length) return;
      for (const [, p] of items) this.stopTx(p!.tx);
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const res = await this.o.tracks("close", {
          sessionDescription: { type: "offer", sdp: offer.sdp ?? pc.localDescription?.sdp ?? "" },
          tracks: items.map(([, p]) => ({ mid: p!.mid })),
        });
        this.assertOk(res);
        if (this.closed) return;
        if (res.sessionDescription?.type === "answer") await pc.setRemoteDescription(res.sessionDescription);
        else if (res.sessionDescription?.type === "offer") await this.answer(pc, res.sessionDescription);
      } catch (e) {
        await this.rollback(pc);
        throw e;
      }
    });
  }

  /** Swaps the track of a published stream (new camera device) without renegotiating. */
  async replacePublished(trackName: string, track: MediaStreamTrack): Promise<void> {
    await this.published.get(trackName)?.tx.sender.replaceTrack(track);
  }

  /** Applies a bitrate (and frame rate) cap to a published stream's sender. */
  async setPublishedParams(trackName: string, maxKbps: number, fps?: number): Promise<void> {
    const p = this.published.get(trackName);
    if (p) await this.setSenderParams(p.tx.sender, maxKbps, fps);
  }

  private async setSenderParams(sender: RTCRtpSender, maxKbps: number, fps?: number): Promise<void> {
    if (!sender.getParameters || !sender.setParameters) return;
    try {
      const p = sender.getParameters();
      p.encodings = p.encodings?.length ? p.encodings : [{}];
      p.encodings[0].maxBitrate = Math.round(maxKbps * 1000);
      if (fps) p.encodings[0].maxFramerate = fps;
      await sender.setParameters(p);
    } catch {
      /* the browser keeps its default; the declared rate still bounds what the meter charges */
    }
  }

  private preferCodecs(tx: RTCRtpTransceiver, pref: CodecPref): void {
    try {
      const caps =
        this.o.getCodecs?.() ??
        (typeof RTCRtpSender !== "undefined" ? RTCRtpSender.getCapabilities?.("video")?.codecs : undefined);
      if (!caps?.length || !tx.setCodecPreferences) return;
      tx.setCodecPreferences(orderCodecs(caps, pref) as RTCRtpCodec[]);
    } catch {
      /* the browser keeps its default order */
    }
  }

  /** A refused offer leaves the connection in have-local-offer, where the next pull's remote offer would fail. */
  private async rollback(pc: RTCPeerConnection): Promise<void> {
    if (pc.signalingState !== "have-local-offer") return;
    try {
      await pc.setLocalDescription({ type: "rollback" });
    } catch {
      /* nothing more to undo */
    }
  }

  private stopTx(tx: RTCRtpTransceiver): void {
    try {
      if (typeof tx.stop === "function") tx.stop();
      else tx.direction = "inactive";
    } catch {
      /* already stopped */
    }
  }

  /** Runs one negotiation at a time, like `enqueue`, but hands the result (or the error) back to the caller. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.then(
      () => {},
      () => {},
    );
    return run;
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
    clearTimeout(this.videoDebounce);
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
    this.desiredVideo.clear();
    this.pulledVideo.clear();
    this.midToVideo.clear();
    this.prevBytes.clear();
    this.published.clear();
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
    const goneVideo = [...this.pulledVideo.keys()].filter((k) => !this.desiredVideo.has(k));
    if (gone.length || goneVideo.length) await this.closeTracks(gone, goneVideo);
    const want = [...this.desired].filter(
      (s) => !this.pulled.has(s) && (this.failures.get(s) ?? 0) <= this.o.pullRetries,
    );
    if (want.length) await this.pull(want);
    const wantVideo = [...this.desiredVideo.entries()].filter(
      ([k]) => !this.pulledVideo.has(k) && (this.videoFailures.get(k) ?? 0) <= this.o.pullRetries,
    );
    // The SFU takes 20 tracks per call and renegotiation is serialized per session: chunks go one after the other.
    for (let i = 0; i < wantVideo.length; i += MAX_PULL_BATCH) {
      if (this.closed) return;
      await this.pullVideo(wantVideo.slice(i, i + MAX_PULL_BATCH));
    }
  }

  private forgetVideo(key: string): void {
    const mid = this.pulledVideo.get(key);
    this.pulledVideo.delete(key);
    if (mid) {
      this.midToVideo.delete(mid);
      this.prevBytes.delete(mid);
    }
    this.videoFailures.delete(key);
    this.reporter.forget(key);
    const t = this.desiredVideo.get(key) ?? splitVKey(key);
    this.o.onVideoGone?.(t.sessionId, t.trackName);
  }

  private async pullVideo(batch: [string, { sessionId: string; trackName: string }][]): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    const fail = (code: string, list: typeof batch) => {
      for (const [k] of list) {
        this.desiredVideo.delete(k);
        this.videoFailures.delete(k);
      }
      this.o.onVideoError?.(
        code,
        list.map(([, t]) => t),
      );
    };
    let res: SfuResponse;
    try {
      res = await this.o.tracks("new", {
        tracks: batch.map(
          ([, t]) => ({ location: "remote", sessionId: t.sessionId, trackName: t.trackName }) satisfies TrackRequest,
        ),
      });
      this.assertOk(res);
    } catch (e) {
      // The server's own refusal carries a `code` (video_limit, too_many_videos...): final, do not retry.
      const code = (e as { code?: string })?.code;
      fail(code ?? (String((e as Error)?.message).startsWith("sfu:") ? "unavailable" : "network"), batch);
      return;
    }
    if (this.closed) return;
    const retry: typeof batch = [];
    for (const [key, t] of batch) {
      const r = res.tracks?.find((x) => x.sessionId === t.sessionId && x.trackName === t.trackName);
      if (!r || r.errorCode || !r.mid) retry.push([key, t]);
      else {
        this.pulledVideo.set(key, r.mid);
        this.midToVideo.set(r.mid, key);
        this.videoFailures.delete(key);
      }
    }
    if (res.sessionDescription?.type === "offer") await this.answer(pc, res.sessionDescription);
    const dead: typeof batch = [];
    for (const item of retry) {
      const n = (this.videoFailures.get(item[0]) ?? 0) + 1;
      this.videoFailures.set(item[0], n);
      if (n > this.o.pullRetries) dead.push(item);
      else this.retryLater(n, () => this.desiredVideo.has(item[0]));
    }
    if (dead.length) fail("unavailable", dead);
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
    this.retryLater(n, () => this.desired.has(sid));
  }

  private retryLater(attempt: number, stillWanted: () => boolean): void {
    const timer = setTimeout(() => {
      this.retryTimers.delete(timer);
      if (stillWanted()) this.enqueue(() => this.reconcile());
    }, this.o.pullRetryMs * attempt);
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

  private async closeTracks(ids: string[], videoKeys: string[] = []): Promise<void> {
    const pc = this.pc!;
    const mids = ids.map((s) => this.pulled.get(s)).filter((m): m is string => !!m);
    for (const k of videoKeys) {
      const mid = this.pulledVideo.get(k);
      if (mid) mids.push(mid);
      this.forgetVideo(k);
    }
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
    const vkey = mid ? this.midToVideo.get(mid) : undefined;
    if (vkey) {
      const t = splitVKey(vkey);
      this.o.onRemoteVideo?.(
        t.sessionId,
        t.trackName,
        ev.streams[0] ?? new MediaStream([ev.track]),
        ev.track.kind === "video" ? "video" : "audio",
      );
      return;
    }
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

  /** Compares what each pulled video really delivers with what the publisher declared (the server's meter trusts that). */
  private checkRates(report: Parameters<typeof readStats>[0]) {
    if (!this.o.onRateReport || !this.o.declaredKbps) return;
    const now = Date.now();
    for (const [mid, kbps] of inboundKbps(report, this.prevBytes)) {
      const key = this.midToVideo.get(mid);
      if (!key) continue;
      const t = splitVKey(key);
      const declared = this.o.declaredKbps(t.sessionId, t.trackName);
      if (declared && this.reporter.feed(key, kbps, declared, now))
        this.o.onRateReport(t.sessionId, t.trackName, Math.round(kbps));
    }
  }

  private startStats() {
    clearInterval(this.statsTimer);
    if (!this.o.onQuality) return;
    this.statsTimer = setInterval(() => {
      const pc = this.pc;
      if (!pc?.getStats) return;
      pc.getStats()
        .then((r) => {
          const report = r as unknown as Parameters<typeof readStats>[0];
          const { rttMs, lossPct } = readStats(report);
          if (!this.closed) this.o.onQuality?.(qualityFromStats(rttMs, lossPct));
          if (!this.closed && this.pulledVideo.size) this.checkRates(report);
        })
        .catch(() => {});
    }, this.o.statsEveryMs);
  }
}
