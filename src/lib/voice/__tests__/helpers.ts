import { vi } from "vitest";

/** A fake RTCPeerConnection good enough for the SFU push / pull / renegotiate flow. */
export class FakePc {
  connectionState = "new";
  ontrack: ((ev: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  transceivers: FakeTx[] = [];
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  closed = false;
  restartCalls = 0;
  /** mids the next remote offer carries; setRemoteDescription(offer) fires ontrack for each. */
  offerMids: string[] = [];
  /** kind of the track each offered mid carries (default audio). */
  offerKinds: Record<string, string> = {};
  /** What getStats() returns (replace to feed inbound-rtp samples). */
  stats: Map<string, Record<string, unknown>> = new Map([
    ["a", { type: "candidate-pair", nominated: true, currentRoundTripTime: 0.04 }],
  ]);
  addTransceiver(track?: unknown) {
    const tx: FakeTx = {
      mid: String(this.transceivers.length),
      sender: fakeSender(),
      track,
      setCodecPreferences: vi.fn(),
      stop: vi.fn(),
    };
    this.transceivers.push(tx);
    return tx;
  }
  async createOffer() {
    return { type: "offer", sdp: "client-offer" };
  }
  async createAnswer() {
    return { type: "answer", sdp: "client-answer" };
  }
  async setLocalDescription(d: { type: string; sdp: string }) {
    this.localDescription = d;
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    this.remoteDescription = d;
    if (d.type === "offer") {
      for (const mid of this.offerMids) {
        const track = { kind: this.offerKinds[mid] ?? "audio" };
        this.ontrack?.({ transceiver: { mid }, track, streams: [fakeStream([track])] });
      }
      this.offerMids = [];
    }
  }
  restartIce() {
    this.restartCalls++;
  }
  async getStats() {
    return this.stats;
  }
  close() {
    this.closed = true;
  }
  setState(s: string) {
    this.connectionState = s;
    this.onconnectionstatechange?.();
  }
}

/** A MediaStream stand-in: enough for the store (tracks by kind). */
export function fakeStream(tracks: { kind: string }[] = []) {
  return {
    id: "stream",
    getTracks: () => tracks,
    getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
    getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
  };
}

export interface FakeTx {
  mid: string;
  sender: ReturnType<typeof fakeSender>;
  track?: unknown;
  setCodecPreferences: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

export function fakeSender() {
  let params: { encodings: { maxBitrate?: number; maxFramerate?: number }[] } = { encodings: [{}] };
  return {
    getParameters: () => params,
    setParameters: vi.fn(async (p: typeof params) => {
      params = p;
    }),
    replaceTrack: vi.fn(async () => {}),
    get maxBitrate() {
      return params.encodings[0]?.maxBitrate;
    },
    get maxFramerate() {
      return params.encodings[0]?.maxFramerate;
    },
  };
}

export interface Call {
  op: string;
  body: Record<string, unknown>;
}

/** A scripted SFU: push gets an answer, pulls get an offer with one mid per track. */
export function fakeSfu(pc: FakePc, opts: { failFirstPull?: Set<string> } = {}) {
  const calls: Call[] = [];
  let nextMid = 1;
  const failed = new Set<string>();
  const handler = async (op: string, body: unknown): Promise<Record<string, unknown>> => {
    const b = body as Record<string, unknown>;
    calls.push({ op, body: b });
    if (op === "renegotiate") return {};
    if (op === "close")
      return { requiresImmediateRenegotiation: true, sessionDescription: { type: "offer", sdp: "close-offer" } };
    const tracks = b.tracks as { location: string; sessionId?: string; trackName: string }[];
    if (b.sessionDescription)
      return { sessionDescription: { type: "answer", sdp: "sfu-answer" }, tracks: [{ mid: "0", trackName: "audio" }] };
    const out = tracks.map((t) => {
      if (opts.failFirstPull?.has(t.sessionId!) && !failed.has(t.sessionId!)) {
        failed.add(t.sessionId!);
        return { sessionId: t.sessionId, trackName: t.trackName, errorCode: "not_found" };
      }
      return { mid: String(nextMid++), sessionId: t.sessionId, trackName: t.trackName };
    });
    pc.offerMids = out.filter((t) => t.mid).map((t) => t.mid!);
    return {
      requiresImmediateRenegotiation: true,
      sessionDescription: { type: "offer", sdp: "sfu-offer" },
      tracks: out,
    };
  };
  return { calls, handler };
}
