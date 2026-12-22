import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { qualityFromStats, readStats, SfuClient, type SfuState } from "../sfuClient";
import { FakePc, fakeSfu } from "./helpers";

const track = { kind: "audio" } as unknown as MediaStreamTrack;

function setup(failFirstPull?: string[]) {
  const pc = new FakePc();
  const sfu = fakeSfu(pc, { failFirstPull: new Set(failFirstPull) });
  const remote: string[] = [];
  const gone: string[] = [];
  const states: SfuState[] = [];
  const client = new SfuClient({
    tracks: sfu.handler as never,
    createPc: () => pc as unknown as RTCPeerConnection,
    onRemote: (sid) => remote.push(sid),
    onRemoteGone: (sid) => gone.push(sid),
    onState: (s) => states.push(s),
    bitrateKbps: 128,
    backoffMs: [100, 200, 400],
    disconnectGraceMs: 50,
  });
  return { pc, sfu, client, remote, gone, states };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("SfuClient", () => {
  it("pushes the mic with our offer and applies the SFU answer", async () => {
    const { pc, sfu, client } = setup();
    await client.start(track);
    expect(sfu.calls[0].op).toBe("new");
    expect(sfu.calls[0].body).toMatchObject({
      sessionDescription: { type: "offer", sdp: "client-offer" },
      tracks: [{ location: "local", mid: "0", trackName: "audio" }],
    });
    expect(pc.remoteDescription).toEqual({ type: "answer", sdp: "sfu-answer" });
  });

  it("caps the sender bitrate at 64 kbps even when asked for 128", async () => {
    const { pc, client } = setup();
    await client.start(track);
    expect(pc.transceivers[0].sender.maxBitrate).toBe(64_000);
  });

  it("pulls everyone in ONE call, then renegotiates once", async () => {
    const { sfu, client, remote } = setup();
    await client.start(track);
    client.setRemotes(["s1", "s2", "s3"]);
    client.setRemotes(["s1", "s2", "s3"]); // a burst is still one call
    await vi.advanceTimersByTimeAsync(250);
    const pulls = sfu.calls.filter((c) => c.op === "new" && !c.body.sessionDescription);
    expect(pulls).toHaveLength(1);
    expect((pulls[0].body.tracks as unknown[]).length).toBe(3);
    expect(sfu.calls.filter((c) => c.op === "renegotiate")).toHaveLength(1);
    expect(sfu.calls.find((c) => c.op === "renegotiate")!.body).toEqual({
      sessionDescription: { type: "answer", sdp: "client-answer" },
    });
    expect(remote.sort()).toEqual(["s1", "s2", "s3"]);
  });

  it("pulls only new people later and closes the tracks of people who leave", async () => {
    const { sfu, client, gone } = setup();
    await client.start(track);
    client.setRemotes(["s1", "s2"]);
    await vi.advanceTimersByTimeAsync(250);
    client.setRemotes(["s1", "s3"]);
    await vi.advanceTimersByTimeAsync(250);
    const pulls = sfu.calls.filter((c) => c.op === "new" && !c.body.sessionDescription);
    expect(pulls).toHaveLength(2);
    expect(pulls[1].body.tracks).toEqual([{ location: "remote", sessionId: "s3", trackName: "audio" }]);
    const close = sfu.calls.filter((c) => c.op === "close");
    expect(close).toHaveLength(1);
    expect(close[0].body).toEqual({ tracks: [{ mid: "2" }] });
    expect(gone).toEqual(["s2"]);
    // the close answer is an offer: it is answered through renegotiate
    expect(sfu.calls.filter((c) => c.op === "renegotiate").length).toBe(3);
  });

  it("retries a track that is not published yet, a bounded number of times", async () => {
    const { sfu, client, remote } = setup(["s2"]);
    await client.start(track);
    client.setRemotes(["s1", "s2"]);
    await vi.advanceTimersByTimeAsync(250);
    expect(remote).toEqual(["s1"]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(remote.sort()).toEqual(["s1", "s2"]);
    const pulls = sfu.calls.filter((c) => c.op === "new" && !c.body.sessionDescription);
    expect(pulls[1].body.tracks).toEqual([{ location: "remote", sessionId: "s2", trackName: "audio" }]);
  });

  it("restarts ICE with backoff, then gives up after the cap", async () => {
    const { pc, client, states } = setup();
    await client.start(track);
    pc.setState("connected");
    expect(states).toEqual(["connected"]);
    pc.setState("failed");
    expect(states.at(-1)).toBe("reconnecting");
    expect(pc.restartCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(pc.restartCalls).toBe(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(pc.restartCalls).toBe(3);
    await vi.advanceTimersByTimeAsync(400);
    expect(states.at(-1)).toBe("failed");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pc.restartCalls).toBe(3);
  });

  it("goes back to connected and resets the counter when ICE recovers", async () => {
    const { pc, client, states } = setup();
    await client.start(track);
    pc.setState("disconnected");
    await vi.advanceTimersByTimeAsync(60);
    expect(pc.restartCalls).toBe(1);
    pc.setState("connected");
    expect(states.at(-1)).toBe("connected");
    await vi.advanceTimersByTimeAsync(5000);
    expect(pc.restartCalls).toBe(1);
  });

  it("close() stops everything and ignores later requests", async () => {
    const { pc, sfu, client } = setup();
    await client.start(track);
    client.setRemotes(["s1"]);
    client.close();
    await vi.advanceTimersByTimeAsync(5000);
    expect(pc.closed).toBe(true);
    expect(sfu.calls).toHaveLength(1);
    client.setRemotes(["s9"]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sfu.calls).toHaveLength(1);
  });

  it("rejects when the SFU refuses the push", async () => {
    const pc = new FakePc();
    const client = new SfuClient({
      tracks: (async () => ({ tracks: [{ errorCode: "nope" }] })) as never,
      createPc: () => pc as unknown as RTCPeerConnection,
      onRemote: () => {},
      onRemoteGone: () => {},
      onState: () => {},
    });
    await expect(client.start(track)).rejects.toThrow(/nope/);
  });
});

describe("connection quality", () => {
  it("labels round trip time and loss", () => {
    expect(qualityFromStats(40, 0)).toBe("good");
    expect(qualityFromStats(200, 0)).toBe("fair");
    expect(qualityFromStats(40, 5)).toBe("fair");
    expect(qualityFromStats(600, 0)).toBe("poor");
    expect(qualityFromStats(40, 20)).toBe("poor");
    expect(qualityFromStats(null, null)).toBeNull();
  });
  it("reads rtt and loss from a stats report", () => {
    const report = new Map<string, Record<string, unknown>>([
      ["a", { type: "candidate-pair", nominated: true, currentRoundTripTime: 0.12 }],
      ["b", { type: "remote-inbound-rtp", fractionLost: 0.03 }],
    ]);
    const r = readStats(report);
    expect(r.rttMs).toBeCloseTo(120);
    expect(r.lossPct).toBeCloseTo(3);
  });
});
