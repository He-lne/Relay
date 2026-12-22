import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuildEvent } from "../../guilds/socket";
import { SfuClient } from "../sfuClient";
import type { Descriptor, Participant } from "../types";
import { fakeStream, FakePc } from "./helpers";

const h = vi.hoisted(() => ({
  hooks: {
    event: new Set<(g: string, e: unknown) => void>(),
    open: new Set<(g: string) => void>(),
    close: new Set<(g: string | null) => void>(),
  },
}));
vi.mock("../../guilds/guildStore", () => ({
  guildHooks: h.hooks,
  guildSnapshot: () => ({ activeGuild: "g1", meId: "me" }),
  sendVoiceSelf: vi.fn(),
  sendVoiceMedia: vi.fn(),
}));
vi.mock("../../settingsStore", () => ({
  settingsStore: () => ({ subscribe: () => () => {}, resolved: () => ({}) }),
}));

import {
  answer4kConfirm,
  resetVideoForTests,
  setStreamMuted,
  startCamera,
  startShare,
  stopCamera,
  stopShare,
  unwatchStream,
  videoDeps,
  watchStream,
} from "../videoStore";
import type { VideoSettings } from "../videoConfig";
import { leaveVoice, joinVoice, resetVoiceForTests, voiceDeps, voiceSnapshot } from "../voiceStore";

class FakeMediaStream {
  constructor(public tracks: { kind: string }[] = []) {}
  getTracks = () => this.tracks;
  getVideoTracks = () => this.tracks.filter((t) => t.kind === "video");
  getAudioTracks = () => this.tracks.filter((t) => t.kind === "audio");
}

const P = (userId: string, over: Partial<Participant> = {}): Participant => ({
  userId,
  channelId: "c1",
  sessionId: `sess-${userId}`,
  joinedAt: 1,
  selfMuted: false,
  selfDeafened: false,
  srvMuted: false,
  srvDeafened: false,
  media: [],
  ...over,
});
const bMedia: Descriptor[] = [
  { kind: "camera", trackName: "cam-b", maxKbps: 1500 },
  { kind: "screen", trackName: "scr-b", maxKbps: 6000 },
  { kind: "screen-audio", trackName: "scra-b", maxKbps: 64 },
];

const vset: VideoSettings = {
  deviceId: "",
  cameraResolution: 720,
  cameraFps: 30,
  cameraMirror: true,
  screenResolution: 1080,
  screenFps: 30,
  screenBitrateKbps: 6000,
  screenContentHint: "motion",
  screenShareAudio: true,
  codec: "auto",
  autoWatch: false,
  confirm4k: true,
};
const voiceSet = {
  noiseSuppression: "off" as const,
  echoCancellation: true,
  autoGainControl: true,
  noiseGate: false,
  deviceId: "",
  inputVolume: 100,
  gateThreshold: 30,
  outputDevice: "",
  outputVolume: 100,
  bitrateKbps: 32,
  pushToTalk: false,
  pushToTalkKey: "KeyV",
  joinSounds: false,
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const vtrack = () => ({
  kind: "video",
  contentHint: "",
  stop: vi.fn(),
  onended: null as null | (() => void),
  applyConstraints: vi.fn(async () => {}),
});
const atrack = () => ({ kind: "audio", stop: vi.fn(), onended: null as null | (() => void) });

interface Entry {
  op: string;
  body: Record<string, unknown>;
}

describe("video store", () => {
  let pc: FakePc;
  let log: Entry[];
  let roster: Participant[];
  let serverMode: "ok" | "deny";
  let failVideoPull: string | null;
  let nextMid: number;
  let egressOnJoin: "ok" | "warn" | "critical";
  const emit = (e: GuildEvent) => h.hooks.event.forEach((fn) => fn("g1", e));
  const tracksCalls = (op: string) => log.filter((e) => e.op === op);
  const videoPulls = () =>
    log.filter(
      (e) =>
        e.op === "new" &&
        !e.body.sessionDescription &&
        (e.body.tracks as { trackName: string }[]).some((t) => t.trackName !== "audio"),
    );

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("MediaStream", FakeMediaStream);
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getDisplayMedia: () => {}, getUserMedia: () => {} },
      configurable: true,
    });
    pc = new FakePc();
    log = [];
    roster = [P("me"), P("b", { media: bMedia })];
    serverMode = "ok";
    failVideoPull = null;
    nextMid = 10;
    egressOnJoin = "ok";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (url.endsWith("/voice/join"))
          return json({
            sessionId: "sess-me",
            token: "tok",
            expiresAt: Date.now() + 1000,
            state: P("me"),
            participants: roster,
            egress: egressOnJoin,
          });
        if (url.endsWith("/voice/leave")) return json({ ok: true });
        if (!url.endsWith("/voice/tracks")) return json({ error: "unexpected" }, 404);
        const b = body.body as {
          sessionDescription?: unknown;
          tracks?: { location: string; mid?: string; trackName: string }[];
        };
        log.push({ op: body.op, body: b as Record<string, unknown> });
        if (body.op === "renegotiate") return json({});
        if (body.op === "close")
          return json(b.sessionDescription ? { sessionDescription: { type: "answer", sdp: "close-answer" } } : {});
        if (b.sessionDescription)
          return json({
            sessionDescription: { type: "answer", sdp: "sfu-answer" },
            tracks: b.tracks!.map((t) => ({ mid: t.mid, trackName: t.trackName })),
          });
        if (failVideoPull && b.tracks!.some((t) => t.trackName === failVideoPull))
          return json({ error: "Video limit reached for today.", code: "video_limit" }, 429);
        const out = b.tracks!.map((t) => {
          const mid = String(nextMid++);
          pc.offerKinds[mid] = t.trackName === "audio" || t.trackName.startsWith("scra") ? "audio" : "video";
          return { mid, ...t };
        });
        pc.offerMids = out.map((t) => t.mid);
        return json({
          requiresImmediateRenegotiation: true,
          sessionDescription: { type: "offer", sdp: "sfu-offer" },
          tracks: out,
        });
      }),
    );
    voiceDeps.createContext = (() => ({ close: vi.fn(async () => {}) })) as never;
    voiceDeps.createMic = (async () => ({
      track: { enabled: true, kind: "audio", stop: vi.fn() },
      setEnabled: vi.fn(),
      setInputVolume: vi.fn(),
      setGate: vi.fn(),
      stop: vi.fn(),
      onChange: null,
    })) as never;
    voiceDeps.createPlayback = (() => ({
      onSpeaking: null,
      add: vi.fn(),
      remove: vi.fn(),
      setUser: vi.fn(),
      setOutputVolume: vi.fn(),
      setOutputDevice: vi.fn(async () => true),
      setDeafened: vi.fn(),
      stop: vi.fn(),
    })) as never;
    voiceDeps.createSfu = ((o) =>
      new SfuClient({
        ...o,
        createPc: () => pc as unknown as RTCPeerConnection,
        getCodecs: () => [
          { mimeType: "video/VP8" },
          { mimeType: "video/H264" },
          { mimeType: "video/VP9" },
          { mimeType: "video/AV1" },
          { mimeType: "video/rtx" },
        ],
      })) as never;
    voiceDeps.settings = () => voiceSet;
    voiceDeps.playSound = vi.fn();
    voiceDeps.sendSelf = vi.fn();
    // A tiny server: a `set` is acknowledged by the `voice` event carrying the media (or refused).
    voiceDeps.sendMedia = vi.fn((msg) => {
      log.push({ op: "socket", body: msg as unknown as Record<string, unknown> });
      if (msg.op !== "set") return;
      if (serverMode === "deny") return emit({ type: "voice-media-error", code: "no_permission", message: "no" });
      emit({
        type: "voice",
        channelId: "c1",
        userId: "me",
        state: P("me", { media: msg.media.map((d) => ({ ...(d as Descriptor) })) }),
      });
    }) as never;
    Object.assign(vset, {
      cameraResolution: 720,
      cameraFps: 30,
      screenResolution: 1080,
      screenFps: 30,
      screenBitrateKbps: 6000,
      codec: "auto",
      autoWatch: false,
      confirm4k: true,
      screenShareAudio: true,
    });
    videoDeps.settings = () => vset;
    videoDeps.ackMs = 1000;
    await joinVoice("c1");
    pc.setState("connected");
    await vi.advanceTimersByTimeAsync(300);
    log.length = 0;
  });
  afterEach(() => {
    resetVideoForTests();
    resetVoiceForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe("camera", () => {
    it("declares the camera over the socket BEFORE pushing the track", async () => {
      const t = vtrack();
      videoDeps.getUserMedia = vi.fn(async () => new FakeMediaStream([t]) as unknown as MediaStream);
      await startCamera();
      const order = log.map((e) => e.op);
      expect(order[0]).toBe("socket");
      expect(order[1]).toBe("new");
      const set = log[0].body as { op: string; media: Descriptor[] };
      expect(set.op).toBe("set");
      expect(set.media).toHaveLength(1);
      expect(set.media[0]).toMatchObject({ kind: "camera", maxKbps: 1500 });
      expect(set.media[0].trackName).toMatch(/^[\w .:+-]{1,64}$/);
      expect(set.media[0].trackName).not.toBe("audio");
      const push = log[1].body as { tracks: { location: string; trackName: string }[] };
      expect(push.tracks[0]).toMatchObject({ location: "local", trackName: set.media[0].trackName });
      expect(voiceSnapshot().cameraOn).toBe(true);
      expect(pc.transceivers.at(-1)!.sender.maxBitrate).toBe(1_500_000);
    });

    it("turning it off stops the track (camera released), withdraws, and closes by mid", async () => {
      const t = vtrack();
      videoDeps.getUserMedia = vi.fn(async () => new FakeMediaStream([t]) as unknown as MediaStream);
      await startCamera();
      log.length = 0;
      await stopCamera();
      expect(t.stop).toHaveBeenCalled();
      expect((log[0].body as { media: unknown[] }).media).toEqual([]);
      const close = tracksCalls("close")[0].body as { tracks: { mid: string }[]; sessionDescription: unknown };
      expect(close.tracks).toHaveLength(1);
      expect(close.sessionDescription).toBeTruthy();
      expect(voiceSnapshot().cameraOn).toBe(false);
      expect(voiceSnapshot().cameraStream).toBeNull();
    });

    it("a refused declaration (no permission) never pushes, releases the camera and shows the reason", async () => {
      const t = vtrack();
      videoDeps.getUserMedia = vi.fn(async () => new FakeMediaStream([t]) as unknown as MediaStream);
      serverMode = "deny";
      await startCamera();
      expect(tracksCalls("new")).toHaveLength(0);
      expect(t.stop).toHaveBeenCalled();
      expect(voiceSnapshot().videoError).toBe("guild.video.err.media.no_permission");
      expect(voiceSnapshot().cameraOn).toBe(false);
    });

    it("maps a blocked camera to its message", async () => {
      videoDeps.getUserMedia = vi.fn(async () => {
        throw Object.assign(new Error("x"), { name: "NotAllowedError" });
      });
      Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
      await startCamera();
      expect(voiceSnapshot().videoError).toBe("guild.video.err.cam.blocked");
      expect(log).toHaveLength(0);
    });
  });

  describe("screenshare", () => {
    const share = (withAudio = true) => {
      const v = vtrack();
      const a = atrack();
      const stream = new FakeMediaStream(withAudio ? [v, a] : [v]);
      videoDeps.getDisplayMedia = vi.fn(async () => stream as unknown as MediaStream);
      return { v, a, stream };
    };

    it("pushes screen and system audio in ONE call, codecs ordered AV1 > VP9 > H.264, and applies the bitrate cap", async () => {
      const { v } = share();
      await startShare();
      const set = (log[0].body as { media: Descriptor[] }).media;
      expect(set.map((d) => d.kind)).toEqual(["screen", "screen-audio"]);
      expect(set[0].maxKbps).toBe(6000);
      expect(set[1].maxKbps).toBe(64);
      expect("confirm4k" in set[0]).toBe(false);
      const pushes = tracksCalls("new");
      expect(pushes).toHaveLength(1);
      expect((pushes[0].body.tracks as unknown[]).length).toBe(2);
      const screenTx = pc.transceivers.at(-2)!;
      const order = (screenTx.setCodecPreferences.mock.calls[0][0] as { mimeType: string }[]).map((c) => c.mimeType);
      expect(order).toEqual(["video/AV1", "video/VP9", "video/H264", "video/VP8", "video/rtx"]);
      expect(screenTx.sender.maxBitrate).toBe(6_000_000);
      expect((v as unknown as { contentHint?: string }).contentHint).toBe("motion");
      expect(voiceSnapshot().sharing).toBe("on");
    });

    it("honours an explicit codec choice and the detail hint", async () => {
      vset.codec = "h264";
      vset.screenContentHint = "detail";
      const { v } = share(false);
      await startShare();
      const tx = pc.transceivers.at(-1)!;
      const order = (tx.setCodecPreferences.mock.calls[0][0] as { mimeType: string }[]).map((c) => c.mimeType);
      expect(order.slice(0, 3)).toEqual(["video/H264", "video/AV1", "video/VP9"]);
      expect((v as unknown as { contentHint?: string }).contentHint).toBe("detail");
      expect((log[0].body as { media: unknown[] }).media).toHaveLength(1);
    });

    it("when the browser's Stop sharing button ends the track, descriptors are withdrawn and the transceivers closed", async () => {
      const { v, a } = share();
      await startShare();
      log.length = 0;
      v.onended!();
      await vi.advanceTimersByTimeAsync(10);
      expect((log[0].body as { media: unknown[] }).media).toEqual([]);
      const close = tracksCalls("close")[0].body as { tracks: unknown[] };
      expect(close.tracks).toHaveLength(2);
      expect(v.stop).toHaveBeenCalled();
      expect(a.stop).toHaveBeenCalled();
      expect(voiceSnapshot().sharing).toBe("off");
    });

    it("allows one share per seat", async () => {
      share();
      await startShare();
      await startShare();
      expect(videoDeps.getDisplayMedia).toHaveBeenCalledTimes(1);
    });

    it("4K: nothing is requested until the confirm dialog is accepted", async () => {
      vset.screenResolution = 2160;
      share();
      const p = startShare();
      await vi.advanceTimersByTimeAsync(0);
      expect(voiceSnapshot().confirm4k).toBe(true);
      expect(videoDeps.getDisplayMedia).not.toHaveBeenCalled();
      answer4kConfirm(false);
      await p;
      expect(videoDeps.getDisplayMedia).not.toHaveBeenCalled();
      expect(voiceSnapshot().sharing).toBe("off");
      expect(log).toHaveLength(0);

      const p2 = startShare();
      await vi.advanceTimersByTimeAsync(0);
      answer4kConfirm(true);
      await p2;
      expect(videoDeps.getDisplayMedia).toHaveBeenCalledTimes(1);
      expect(voiceSnapshot().sharing).toBe("on");
    });

    it("confirm4k:true goes on the descriptor only for a rate above 12000 and only after confirmation (or with the dialog turned off)", async () => {
      vset.screenBitrateKbps = 20000;
      share(false);
      const p = startShare();
      await vi.advanceTimersByTimeAsync(0);
      answer4kConfirm(true);
      await p;
      expect((log[0].body as { media: Descriptor[] }).media[0]).toMatchObject({ maxKbps: 20000, confirm4k: true });
      await stopShare();

      log.length = 0;
      vset.confirm4k = false;
      share(false);
      await startShare();
      expect(voiceSnapshot().confirm4k).toBe(false);
      expect((log[0].body as { media: Descriptor[] }).media[0]).toMatchObject({ maxKbps: 20000, confirm4k: true });
    });

    it("a share cancelled in the browser picker is not an error", async () => {
      videoDeps.getDisplayMedia = vi.fn(async () => {
        throw Object.assign(new Error("x"), { name: "NotAllowedError" });
      });
      await startShare();
      expect(voiceSnapshot().sharing).toBe("off");
      expect(voiceSnapshot().videoError).toBeNull();
    });

    it("at egress warn the share falls back to 1080p30 and 8000 kbps, also while running", async () => {
      vset.screenResolution = 1440;
      vset.screenFps = 60;
      vset.screenBitrateKbps = 12000;
      const { v } = share(false);
      await startShare();
      expect((log[0].body as { media: Descriptor[] }).media[0].maxKbps).toBe(12000);
      log.length = 0;
      emit({ type: "voice-egress", level: "warn" });
      await vi.advanceTimersByTimeAsync(50);
      expect(voiceSnapshot().egress).toBe("warn");
      expect((log[0].body as { media: Descriptor[] }).media[0].maxKbps).toBe(8000);
      expect(pc.transceivers.at(-1)!.sender.maxBitrate).toBe(8_000_000);
      expect(pc.transceivers.at(-1)!.sender.maxFramerate).toBe(30);
      expect(v.applyConstraints).toHaveBeenCalled();
    });
  });

  describe("watching", () => {
    it("pulls nothing until Watch is clicked", async () => {
      await vi.advanceTimersByTimeAsync(1000);
      expect(videoPulls()).toHaveLength(0);
      expect(voiceSnapshot().watching).toEqual({});
    });

    it("batches Watch clicks into one pull (screen brings its sound), then unwatch closes by mid", async () => {
      watchStream("sess-b", "camera");
      watchStream("sess-b", "screen");
      await vi.advanceTimersByTimeAsync(600);
      const pulls = videoPulls();
      expect(pulls).toHaveLength(1);
      expect((pulls[0].body.tracks as { trackName: string }[]).map((t) => t.trackName)).toEqual([
        "cam-b",
        "scr-b",
        "scra-b",
      ]);
      expect(tracksCalls("renegotiate")).toHaveLength(1);
      const s = voiceSnapshot();
      expect(Object.keys(s.watching).sort()).toEqual(["sess-b|camera", "sess-b|screen"]);
      expect(s.streams["sess-b|camera"].getTracks()).toHaveLength(1);
      expect(s.streams["sess-b|screen"].getTracks()).toHaveLength(2);

      log.length = 0;
      unwatchStream("sess-b", "camera");
      await vi.advanceTimersByTimeAsync(600);
      const close = tracksCalls("close");
      expect(close).toHaveLength(1);
      expect(close[0].body).toEqual({ tracks: [{ mid: "11" }] });
      expect(voiceSnapshot().streams["sess-b|camera"]).toBeUndefined();
      expect(voiceSnapshot().streams["sess-b|screen"]).toBeDefined();
    });

    it("autoWatchStreams pulls everything declared, up to 6 videos", async () => {
      vset.autoWatch = true;
      roster = [
        P("me"),
        ...["a", "b", "c", "d", "e", "f", "g"].map((u) =>
          P(u, { media: [{ kind: "camera", trackName: `cam-${u}`, maxKbps: 1500 }] }),
        ),
      ];
      emit({ type: "voice", channelId: "c1", userId: "a", state: roster[1] });
      for (const p of roster.slice(2)) emit({ type: "voice", channelId: "c1", userId: p.userId, state: p });
      await vi.advanceTimersByTimeAsync(600);
      expect(Object.keys(voiceSnapshot().watching)).toHaveLength(6);
      const names = videoPulls().flatMap((p) => (p.body.tracks as { trackName: string }[]).map((t) => t.trackName));
      expect(names).toHaveLength(6);
    });

    it("refuses a 7th video on the client", async () => {
      roster = [
        P("me"),
        ...["a", "b", "c", "d", "e", "f", "g"].map((u) =>
          P(u, { media: [{ kind: "camera", trackName: `cam-${u}`, maxKbps: 1500 }] }),
        ),
      ];
      for (const p of roster.slice(1)) emit({ type: "voice", channelId: "c1", userId: p.userId, state: p });
      for (const u of ["a", "b", "c", "d", "e", "f", "g"]) watchStream(`sess-${u}`, "camera");
      expect(Object.keys(voiceSnapshot().watching)).toHaveLength(6);
      expect(voiceSnapshot().videoError).toBe("guild.video.err.pull.too_many_videos");
    });

    it("maps a server refusal code to its message and does not keep retrying", async () => {
      failVideoPull = "cam-b";
      watchStream("sess-b", "camera");
      await vi.advanceTimersByTimeAsync(600);
      expect(voiceSnapshot().videoError).toBe("guild.video.err.pull.video_limit");
      expect(voiceSnapshot().watching).toEqual({});
      const before = videoPulls().length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(videoPulls()).toHaveLength(before);
    });

    it("voice-pull-closed drops the tile and renegotiates (limit also stops re-pulling)", async () => {
      watchStream("sess-b", "camera");
      await vi.advanceTimersByTimeAsync(600);
      expect(voiceSnapshot().streams["sess-b|camera"]).toBeDefined();
      log.length = 0;
      emit({ type: "voice-pull-closed", sessionId: "sess-b", trackName: "cam-b", reason: "limit" });
      await vi.advanceTimersByTimeAsync(600);
      expect(voiceSnapshot().streams["sess-b|camera"]).toBeUndefined();
      expect(voiceSnapshot().watching).toEqual({});
      expect(voiceSnapshot().videoError).toBe("guild.video.closed.limit");
      expect(tracksCalls("close")[0].body).toEqual({ tracks: [{ mid: "11" }] });
      expect(videoPulls()).toHaveLength(0);
    });

    it("a withdrawn stream keeps my Watch for when it comes back", async () => {
      watchStream("sess-b", "camera");
      await vi.advanceTimersByTimeAsync(600);
      emit({ type: "voice-pull-closed", sessionId: "sess-b", trackName: "cam-b", reason: "withdrawn" });
      emit({ type: "voice", channelId: "c1", userId: "b", state: P("b", { media: [] }) });
      await vi.advanceTimersByTimeAsync(600);
      expect(voiceSnapshot().watching).toEqual({});
      emit({
        type: "voice",
        channelId: "c1",
        userId: "b",
        state: P("b", { media: [{ kind: "camera", trackName: "cam-b2", maxKbps: 1500 }] }),
      });
      await vi.advanceTimersByTimeAsync(600);
      expect(Object.keys(voiceSnapshot().watching)).toEqual(["sess-b|camera"]);
      expect((videoPulls().at(-1)!.body.tracks as { trackName: string }[])[0].trackName).toBe("cam-b2");
    });

    it("critical egress closes what runs and refuses new watching; voice stays", async () => {
      watchStream("sess-b", "camera");
      await vi.advanceTimersByTimeAsync(600);
      log.length = 0;
      emit({ type: "voice-egress", level: "critical" });
      await vi.advanceTimersByTimeAsync(600);
      expect(voiceSnapshot().watching).toEqual({});
      expect(tracksCalls("close")).toHaveLength(1);
      expect(voiceSnapshot().phase).toBe("connected");
      watchStream("sess-b", "screen");
      expect(voiceSnapshot().videoError).toBe("guild.video.egress.noVideo");
      expect(voiceSnapshot().watching).toEqual({});
    });

    it("per-stream mute is local state only", () => {
      setStreamMuted("sess-b|screen", true);
      expect(voiceSnapshot().streamMuted["sess-b|screen"]).toBe(true);
      expect(log).toHaveLength(0);
    });
  });

  it("leaving the call stops my camera and share tracks and forgets streams", async () => {
    const t = vtrack();
    videoDeps.getUserMedia = vi.fn(async () => new FakeMediaStream([t]) as unknown as MediaStream);
    await startCamera();
    watchStream("sess-b", "camera");
    await vi.advanceTimersByTimeAsync(600);
    leaveVoice();
    expect(t.stop).toHaveBeenCalled();
    expect(voiceSnapshot().cameraOn).toBe(false);
    expect(voiceSnapshot().watching).toEqual({});
    expect(voiceSnapshot().streams).toEqual({});
  });

  it("critical egress stops my camera (light off) and share: nobody can pull them", async () => {
    const t = vtrack();
    videoDeps.getUserMedia = vi.fn(async () => new FakeMediaStream([t]) as unknown as MediaStream);
    await startCamera();
    expect(voiceSnapshot().cameraOn).toBe(true);
    emit({ type: "voice-egress", level: "critical" });
    await vi.advanceTimersByTimeAsync(600);
    expect(t.stop).toHaveBeenCalled();
    expect(voiceSnapshot().cameraOn).toBe(false);
    expect(voiceSnapshot().videoError).toBe("guild.video.egress.noVideo");
    expect(voiceSnapshot().phase).toBe("connected");
  });

  it("uses the egress level from the join response", async () => {
    leaveVoice();
    egressOnJoin = "warn";
    await joinVoice("c1");
    expect(voiceSnapshot().egress).toBe("warn");
  });

  it("stream stand-in sanity", () => {
    expect(fakeStream([{ kind: "video" }]).getVideoTracks()).toHaveLength(1);
  });
});
