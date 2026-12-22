import { describe, expect, it } from "vitest";
import {
  availableStreams,
  cameraConstraints,
  cameraFpsCap,
  cameraPlan,
  displayConstraints,
  gateFor,
  inboundKbps,
  mediaErrorKey,
  newTrackName,
  orderCodecs,
  pipSupported,
  pullErrorKey,
  RateReporter,
  sameMedia,
  screenDescriptors,
  screenPlan,
  TRACK_NAME_RE,
  tracksForTile,
  wantedStreams,
} from "../videoConfig";
import type { Participant } from "../types";

const part = (sessionId: string, media: Participant["media"] = []): Participant => ({
  userId: sessionId,
  channelId: "c",
  sessionId,
  joinedAt: 1,
  selfMuted: false,
  selfDeafened: false,
  srvMuted: false,
  srvDeafened: false,
  media,
});

describe("camera plan and constraints", () => {
  it("caps fps at 30 above 720p, keeps 60 at 720p and below", () => {
    expect(cameraFpsCap(1080)).toBe(30);
    expect(cameraPlan({ cameraResolution: 1080, cameraFps: 60 }).fps).toBe(30);
    expect(cameraPlan({ cameraResolution: 720, cameraFps: 60 }).fps).toBe(60);
    expect(cameraPlan({ cameraResolution: 480, cameraFps: 15 }).fps).toBe(15);
  });
  it("never declares more than the 2500 kbps camera cap", () => {
    for (const r of [360, 480, 720, 1080] as const)
      for (const f of [15, 30, 60] as const)
        expect(cameraPlan({ cameraResolution: r, cameraFps: f }).maxKbps).toBeLessThanOrEqual(2500);
    expect(cameraPlan({ cameraResolution: 720, cameraFps: 60 }).maxKbps).toBe(2250);
  });
  it("falls back to 30 fps when the egress level is not ok", () => {
    expect(cameraPlan({ cameraResolution: 720, cameraFps: 60 }, "warn").fps).toBe(30);
  });
  it("builds getUserMedia constraints with the device id only when one is picked", () => {
    const plan = cameraPlan({ cameraResolution: 720, cameraFps: 30 });
    const c = cameraConstraints(plan, "dev1");
    expect(c.audio).toBe(false);
    expect(c.video).toMatchObject({
      deviceId: { exact: "dev1" },
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 30 },
    });
    expect((cameraConstraints(plan, "").video as MediaTrackConstraints).deviceId).toBeUndefined();
  });
  it("garbage settings fall back to the defaults", () => {
    expect(cameraPlan({ cameraResolution: 999 as never, cameraFps: 7 as never })).toMatchObject({
      height: 720,
      fps: 30,
    });
  });
});

describe("screen plan and descriptors", () => {
  const base = { screenResolution: 1080 as const, screenFps: 30 as const, screenBitrateKbps: 6000 };
  it("clamps the bitrate to 1000..20000", () => {
    expect(screenPlan({ ...base, screenBitrateKbps: 10 }).maxKbps).toBe(1000);
    expect(screenPlan({ ...base, screenBitrateKbps: 99999 }).maxKbps).toBe(20000);
  });
  it("needs the confirmation for 4K or above 12000 kbps", () => {
    expect(screenPlan(base).needsConfirm).toBe(false);
    expect(screenPlan({ ...base, screenResolution: 1440, screenFps: 60, screenBitrateKbps: 12000 }).needsConfirm).toBe(
      false,
    );
    expect(screenPlan({ ...base, screenResolution: 2160 }).needsConfirm).toBe(true);
    expect(screenPlan({ ...base, screenBitrateKbps: 12500 }).needsConfirm).toBe(true);
  });
  it("flags 4K60 as quality-limited", () => {
    expect(
      screenPlan({ ...base, screenResolution: 2160, screenFps: 60, screenBitrateKbps: 20000 }).qualityLimited,
    ).toBe(true);
    expect(screenPlan({ ...base, screenResolution: 2160, screenFps: 30 }).qualityLimited).toBe(false);
  });
  it("falls back to 1080p30 and 8000 kbps at warn", () => {
    const p = screenPlan({ screenResolution: 2160, screenFps: 60, screenBitrateKbps: 20000 }, "warn");
    expect(p).toMatchObject({ height: 1080, fps: 30, maxKbps: 8000, needsConfirm: false });
    expect(screenPlan({ ...base, screenBitrateKbps: 3000 }, "warn").maxKbps).toBe(3000);
  });
  it("builds display constraints", () => {
    const c = displayConstraints(screenPlan(base), true);
    expect(c.audio).toBe(true);
    expect(c.video).toMatchObject({ width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { max: 30 } });
  });
  it("sets confirm4k only above 12000 and only once confirmed; adds screen-audio as its own descriptor", () => {
    const names = { screen: "scr-1", audio: "scra-1" };
    const heavy = screenPlan({ ...base, screenBitrateKbps: 20000 });
    expect(screenDescriptors(heavy, names, false, false)[0]).not.toHaveProperty("confirm4k");
    expect(screenDescriptors(heavy, names, true, true)).toEqual([
      { kind: "screen", trackName: "scr-1", maxKbps: 20000, confirm4k: true },
      { kind: "screen-audio", trackName: "scra-1", maxKbps: 64 },
    ]);
    expect(screenDescriptors(screenPlan(base), names, false, true)[0]).not.toHaveProperty("confirm4k");
  });
  it("track names match the server's pattern and are unique", () => {
    const a = newTrackName("cam");
    const b = newTrackName("cam");
    expect(a).not.toBe(b);
    for (const n of [a, newTrackName("scr"), newTrackName("scra")]) {
      expect(TRACK_NAME_RE.test(n)).toBe(true);
      expect(n).not.toBe("audio");
    }
  });
});

describe("codec order", () => {
  const caps = ["video/VP8", "video/H264", "video/VP9", "video/rtx", "video/AV1"].map((mimeType) => ({ mimeType }));
  const names = (l: { mimeType: string }[]) => l.map((c) => c.mimeType);
  it("auto: AV1 > VP9 > H.264, the rest after, nothing removed", () => {
    expect(names(orderCodecs(caps, "auto"))).toEqual([
      "video/AV1",
      "video/VP9",
      "video/H264",
      "video/VP8",
      "video/rtx",
    ]);
  });
  it("an explicit pick goes first", () => {
    expect(names(orderCodecs(caps, "h264")).slice(0, 3)).toEqual(["video/H264", "video/AV1", "video/VP9"]);
    expect(names(orderCodecs(caps, "vp9"))[0]).toBe("video/VP9");
  });
  it("a missing codec is simply skipped", () => {
    expect(names(orderCodecs([{ mimeType: "video/VP8" }, { mimeType: "video/H264" }], "av1"))).toEqual([
      "video/H264",
      "video/VP8",
    ]);
  });
});

describe("guards and error keys", () => {
  it("picture in picture only when the document says it is enabled", () => {
    expect(pipSupported({ pictureInPictureEnabled: true })).toBe(true);
    expect(pipSupported({ pictureInPictureEnabled: false })).toBe(false);
    expect(pipSupported({} as Document)).toBe(false);
    expect(pipSupported(undefined)).toBe(false);
  });
  it("gates buttons on the permission bits", () => {
    expect(gateFor(null, 1 << 15)).toBe("ok");
    expect(gateFor(1 << 15, 1 << 15)).toBe("ok");
    expect(gateFor(1 << 16, 1 << 15)).toBe("needsPermission");
  });
  it("maps every documented pull and media code, and unknown codes to generic", () => {
    for (const c of [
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
    ])
      expect(pullErrorKey(c)).toBe(`guild.video.err.pull.${c}`);
    for (const c of [
      "not_in_call",
      "rate_limited",
      "bad_descriptor",
      "no_permission",
      "too_fast",
      "needs_confirm4k",
      "too_many_shares",
      "stripped",
    ])
      expect(mediaErrorKey(c)).toBe(`guild.video.err.media.${c}`);
    expect(pullErrorKey("weird")).toBe("guild.video.err.pull.generic");
    expect(pullErrorKey(undefined)).toBe("guild.video.err.pull.generic");
    expect(mediaErrorKey("weird")).toBe("guild.video.err.media.generic");
  });
});

describe("watch set", () => {
  const list = [
    part("me", [{ kind: "camera", trackName: "c0", maxKbps: 1 }]),
    part("a", [
      { kind: "camera", trackName: "ca", maxKbps: 1 },
      { kind: "screen", trackName: "sa", maxKbps: 1 },
      { kind: "screen-audio", trackName: "xa", maxKbps: 64 },
    ]),
    part("b"),
  ];
  it("lists other people's streams, screen first", () => {
    expect(availableStreams(list, "me")).toEqual(["a|screen", "a|camera"]);
  });
  const w = (over: Partial<Parameters<typeof wantedStreams>[0]> = {}) =>
    wantedStreams({
      explicit: [],
      dismissed: new Set(),
      available: ["a|screen", "a|camera"],
      autoWatch: false,
      egress: "ok",
      deafened: false,
      ...over,
    });
  it("pulls nothing without a click, only what was clicked and is available", () => {
    expect(w()).toEqual([]);
    expect(w({ explicit: ["a|camera", "z|camera"] })).toEqual(["a|camera"]);
  });
  it("auto-watch adds the rest except dismissed, at most 6", () => {
    expect(w({ autoWatch: true, dismissed: new Set(["a|screen"]) })).toEqual(["a|camera"]);
    const many = Array.from({ length: 9 }, (_, i) => `s${i}|camera`);
    expect(w({ autoWatch: true, available: many })).toHaveLength(6);
    expect(w({ explicit: many, available: many })).toHaveLength(6);
  });
  it("nothing at critical/full egress or while deafened", () => {
    expect(w({ explicit: ["a|camera"], egress: "critical" })).toEqual([]);
    expect(w({ explicit: ["a|camera"], egress: "full" })).toEqual([]);
    expect(w({ explicit: ["a|camera"], deafened: true })).toEqual([]);
    expect(w({ explicit: ["a|camera"], egress: "warn" })).toEqual(["a|camera"]);
  });
  it("a screen tile brings its system audio, a camera does not", () => {
    expect(tracksForTile(list[1], "screen").map((t) => t.trackName)).toEqual(["sa", "xa"]);
    expect(tracksForTile(list[1], "camera").map((t) => t.trackName)).toEqual(["ca"]);
    expect(tracksForTile(list[2], "camera")).toEqual([]);
  });
  it("compares descriptor sets by kind and name", () => {
    expect(
      sameMedia([{ kind: "camera", trackName: "x", maxKbps: 1 }], [{ kind: "camera", trackName: "x", maxKbps: 9 }]),
    ).toBe(true);
    expect(sameMedia([], undefined)).toBe(true);
    expect(sameMedia([{ kind: "camera", trackName: "x", maxKbps: 1 }], [])).toBe(false);
  });
});

describe("rate reports", () => {
  const rep = (...stats: Record<string, unknown>[]) => ({
    forEach: (cb: (v: Record<string, unknown>) => void) => stats.forEach(cb),
  });
  it("computes inbound kbps per mid between samples", () => {
    const prev = new Map<string, { bytes: number; ts: number }>();
    expect(
      inboundKbps(rep({ type: "inbound-rtp", kind: "video", mid: "5", bytesReceived: 0, timestamp: 1000 }), prev).size,
    ).toBe(0);
    const out = inboundKbps(
      rep({ type: "inbound-rtp", kind: "video", mid: "5", bytesReceived: 1_250_000, timestamp: 6000 }),
      prev,
    );
    expect(out.get("5")).toBeCloseTo(2000, 0); // 1.25 MB in 5 s = 2000 kbps
    expect(
      inboundKbps(rep({ type: "inbound-rtp", kind: "audio", mid: "1", bytesReceived: 5, timestamp: 1 }), prev).size,
    ).toBe(0);
  });
  it("reports after 3 samples above 1.5x, then at most once per cooldown", () => {
    const r = new RateReporter(3, 300_000);
    expect(r.feed("k", 3000, 1500, 0)).toBe(false); // 2x but only sample 1
    expect(r.feed("k", 3000, 1500, 1)).toBe(false);
    expect(r.feed("k", 3000, 1500, 2)).toBe(true);
    for (let i = 3; i < 8; i++) expect(r.feed("k", 3000, 1500, i)).toBe(false);
    expect(r.feed("k", 3000, 1500, 400_000)).toBe(true); // still anomalous after the cooldown: report again
  });
  it("normal use is silent and a dip resets the count", () => {
    const r = new RateReporter(3, 1000);
    for (let i = 0; i < 20; i++) expect(r.feed("k", 1500 * 1.4, 1500, i)).toBe(false);
    r.feed("k", 4000, 1500, 100);
    r.feed("k", 4000, 1500, 101);
    r.feed("k", 1000, 1500, 102);
    expect(r.feed("k", 4000, 1500, 103)).toBe(false);
  });
});
