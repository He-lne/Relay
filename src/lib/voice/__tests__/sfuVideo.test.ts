import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SfuClient } from "../sfuClient";
import { fakeStream, FakePc } from "./helpers";

interface Call {
  op: string;
  body: Record<string, unknown>;
}

function setup(opts: { fail?: (tracks: { trackName: string }[]) => Error | null; declared?: number } = {}) {
  const pc = new FakePc();
  const calls: Call[] = [];
  let mid = 1;
  const tracks = async (op: string, body: unknown) => {
    const b = body as { tracks?: { trackName: string; sessionId?: string }[]; sessionDescription?: unknown };
    calls.push({ op, body: b as Record<string, unknown> });
    if (op === "renegotiate") return {};
    if (op === "close") return {};
    if (b.sessionDescription)
      return { sessionDescription: { type: "answer", sdp: "a" }, tracks: [{ mid: "0", trackName: "audio" }] };
    const err = opts.fail?.(b.tracks!);
    if (err) throw err;
    const out = b.tracks!.map((t) => {
      const m = String(mid++);
      pc.offerKinds[m] = "video";
      return { mid: m, ...t };
    });
    pc.offerMids = out.map((t) => t.mid);
    return { sessionDescription: { type: "offer", sdp: "o" }, tracks: out };
  };
  const events = {
    remote: [] as string[],
    gone: [] as string[],
    errors: [] as { code: string; n: number }[],
    reports: [] as number[],
  };
  const client = new SfuClient({
    tracks: tracks as never,
    createPc: () => pc as unknown as RTCPeerConnection,
    onRemote: () => {},
    onRemoteGone: () => {},
    onState: () => {},
    onQuality: () => {},
    statsEveryMs: 1000,
    onRemoteVideo: (s, t) => events.remote.push(`${s}|${t}`),
    onVideoGone: (s, t) => events.gone.push(`${s}|${t}`),
    onVideoError: (code, list) => events.errors.push({ code, n: list.length }),
    onRateReport: (_s, _t, kbps) => events.reports.push(kbps),
    declaredKbps: () => opts.declared ?? 1500,
  });
  return { pc, calls, client, events };
}
const audio = { kind: "audio" } as unknown as MediaStreamTrack;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("SfuClient video pulls", () => {
  it("chunks more than 20 tracks into sequential calls of at most 20, each renegotiated", async () => {
    const { client, calls } = setup();
    await client.start(audio);
    client.setVideos(Array.from({ length: 45 }, (_, i) => ({ sessionId: `s${i}`, trackName: `t${i}` })));
    await vi.advanceTimersByTimeAsync(600);
    const pulls = calls.filter((c) => c.op === "new" && !c.body.sessionDescription);
    expect(pulls.map((p) => (p.body.tracks as unknown[]).length)).toEqual([20, 20, 5]);
    expect(calls.filter((c) => c.op === "renegotiate")).toHaveLength(3);
    // sequential: pull, renegotiate, pull, renegotiate...
    expect(calls.slice(1).map((c) => c.op)).toEqual(["new", "renegotiate", "new", "renegotiate", "new", "renegotiate"]);
  });

  it("a burst of setVideos is one pull; unwatching closes by mid in one call", async () => {
    const { client, calls, events } = setup();
    await client.start(audio);
    client.setVideos([{ sessionId: "a", trackName: "x" }]);
    client.setVideos([
      { sessionId: "a", trackName: "x" },
      { sessionId: "b", trackName: "y" },
    ]);
    await vi.advanceTimersByTimeAsync(600);
    expect(calls.filter((c) => c.op === "new" && !c.body.sessionDescription)).toHaveLength(1);
    expect(events.remote.sort()).toEqual(["a|x", "b|y"]);
    client.setVideos([{ sessionId: "b", trackName: "y" }]);
    await vi.advanceTimersByTimeAsync(600);
    const close = calls.filter((c) => c.op === "close");
    expect(close).toHaveLength(1);
    expect(close[0].body).toEqual({ tracks: [{ mid: "1" }] });
    expect(events.gone).toEqual(["a|x"]);
  });

  it("a server refusal with a code is reported once and not retried", async () => {
    const { client, calls, events } = setup({
      fail: () => Object.assign(new Error("no"), { code: "too_many_videos" }),
    });
    await client.start(audio);
    client.setVideos([
      { sessionId: "a", trackName: "x" },
      { sessionId: "b", trackName: "y" },
    ]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(events.errors).toEqual([{ code: "too_many_videos", n: 2 }]);
    expect(calls.filter((c) => c.op === "new" && !c.body.sessionDescription)).toHaveLength(1);
  });
});

describe("SfuClient rate reports", () => {
  const sample = (pc: FakePc, bytes: number, ts: number) =>
    (pc.stats = new Map([
      ["v", { type: "inbound-rtp", kind: "video", mid: "1", bytesReceived: bytes, timestamp: ts }],
    ]));

  it("reports once when the inbound rate stays above 1.5x the declared rate", async () => {
    const { pc, client, events } = setup({ declared: 1000 });
    await client.start(audio);
    pc.setState("connected");
    client.setVideos([{ sessionId: "a", trackName: "x" }]);
    await vi.advanceTimersByTimeAsync(600);
    // 1 s per sample, 500 kB per second = 4000 kbps (4x declared)
    for (let i = 0; i < 8; i++) {
      sample(pc, i * 500_000, 1000 * (i + 1));
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(events.reports).toHaveLength(1);
    expect(events.reports[0]).toBeGreaterThan(3500);
  });

  it("stays silent when the stream behaves", async () => {
    const { pc, client, events } = setup({ declared: 1000 });
    await client.start(audio);
    pc.setState("connected");
    client.setVideos([{ sessionId: "a", trackName: "x" }]);
    await vi.advanceTimersByTimeAsync(600);
    for (let i = 0; i < 10; i++) {
      sample(pc, i * 125_000, 1000 * (i + 1)); // 1000 kbps
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(events.reports).toHaveLength(0);
  });
});

describe("SfuClient publishing", () => {
  it("publish pushes all tracks in one offer and unpublish stops the transceivers and closes by mid", async () => {
    const { pc, client, calls } = setup();
    await client.start(audio);
    calls.length = 0;
    const v = { kind: "video" } as unknown as MediaStreamTrack;
    const a = { kind: "audio" } as unknown as MediaStreamTrack;
    await client.publish([
      { track: v, trackName: "scr-1", maxKbps: 8000, fps: 30, codec: "vp9" },
      { track: a, trackName: "scra-1", maxKbps: 64 },
    ]);
    expect(calls).toHaveLength(1);
    expect((calls[0].body.tracks as { mid: string; trackName: string }[]).map((t) => t.trackName)).toEqual([
      "scr-1",
      "scra-1",
    ]);
    expect(pc.transceivers[1].sender.maxBitrate).toBe(8_000_000);
    expect(pc.transceivers[1].sender.maxFramerate).toBe(30);
    expect(pc.transceivers[2].setCodecPreferences).not.toHaveBeenCalled(); // audio keeps its codecs
    calls.length = 0;
    await client.unpublish(["scr-1", "scra-1"]);
    expect(pc.transceivers[1].stop).toHaveBeenCalled();
    expect(calls[0].op).toBe("close");
    expect(calls[0].body.tracks).toEqual([{ mid: "1" }, { mid: "2" }]);
  });

  it("a refused publish rolls the transceivers back and rejects", async () => {
    const { pc, client } = setup();
    await client.start(audio);
    pc.setRemoteDescription = vi.fn(async () => {
      throw new Error("bad sdp");
    });
    await expect(
      client.publish([{ track: { kind: "video" } as unknown as MediaStreamTrack, trackName: "cam-1", maxKbps: 1000 }]),
    ).rejects.toThrow();
    expect(pc.transceivers[1].stop).toHaveBeenCalled();
    void fakeStream;
  });
});
