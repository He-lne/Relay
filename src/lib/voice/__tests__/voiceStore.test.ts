import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuildEvent } from "../../guilds/socket";
import { SfuClient } from "../sfuClient";
import type { Participant } from "../types";
import { FakePc, fakeSfu } from "./helpers";

const h = vi.hoisted(() => ({
  hooks: {
    event: new Set<(g: string, e: unknown) => void>(),
    open: new Set<(g: string) => void>(),
    close: new Set<(g: string | null) => void>(),
  },
  sendVoiceSelf: vi.fn(),
}));
vi.mock("../../guilds/guildStore", () => ({
  guildHooks: h.hooks,
  guildSnapshot: () => ({ activeGuild: "g1", meId: "me" }),
  sendVoiceSelf: h.sendVoiceSelf,
  sendVoiceMedia: vi.fn(),
}));

import {
  applyVoiceEvent,
  errorKey,
  findParticipant,
  isTransmitting,
  joinVoice,
  leaveVoice,
  remoteSessions,
  resetVoiceForTests,
  setPttHeld,
  setUserPref,
  toggleDeafen,
  toggleMute,
  voiceDeps,
  voiceSnapshot,
} from "../voiceStore";
import { ApiError } from "../../api";
import { attachPushToTalk, isTypingTarget } from "../ptt";

const P = (userId: string, channelId: string, over: Partial<Participant> = {}): Participant => ({
  userId,
  channelId,
  sessionId: `sess-${userId}`,
  joinedAt: 1,
  selfMuted: false,
  selfDeafened: false,
  srvMuted: false,
  srvDeafened: false,
  ...over,
});

describe("voice reducers", () => {
  it("adds, moves and removes people; one channel per person", () => {
    let c = applyVoiceEvent({}, "c1", "a", P("a", "c1"));
    c = applyVoiceEvent(c, "c1", "b", P("b", "c1", { joinedAt: 2 }));
    expect(c.c1.map((p) => p.userId)).toEqual(["a", "b"]);
    c = applyVoiceEvent(c, "c2", "a", P("a", "c2"));
    expect(c.c1.map((p) => p.userId)).toEqual(["b"]);
    expect(c.c2.map((p) => p.userId)).toEqual(["a"]);
    c = applyVoiceEvent(c, "c2", "a", null);
    expect(c.c2).toBeUndefined();
    expect(findParticipant(c, "b")?.channelId).toBe("c1");
    expect(findParticipant(c, "zz")).toBeNull();
  });
  it("replaces a changed state (mute toggle) without duplicating", () => {
    let c = applyVoiceEvent({}, "c1", "a", P("a", "c1"));
    c = applyVoiceEvent(c, "c1", "a", P("a", "c1", { selfMuted: true }));
    expect(c.c1).toHaveLength(1);
    expect(c.c1[0].selfMuted).toBe(true);
  });
  it("lists the sessions to pull: others in my channel", () => {
    let c = applyVoiceEvent({}, "c1", "me", P("me", "c1"));
    c = applyVoiceEvent(c, "c1", "b", P("b", "c1"));
    c = applyVoiceEvent(c, "c2", "x", P("x", "c2"));
    expect(remoteSessions(c, "c1", "me")).toEqual(["sess-b"]);
  });
  it("leaves out server-muted people, and everyone when I am server-deafened (the server would refuse the batch)", () => {
    let c = applyVoiceEvent({}, "c1", "me", P("me", "c1"));
    c = applyVoiceEvent(c, "c1", "b", P("b", "c1"));
    c = applyVoiceEvent(c, "c1", "m", P("m", "c1", { srvMuted: true }));
    expect(remoteSessions(c, "c1", "me")).toEqual(["sess-b"]);
    c = applyVoiceEvent(c, "c1", "me", P("me", "c1", { srvDeafened: true }));
    expect(remoteSessions(c, "c1", "me")).toEqual([]);
  });
  it("decides when the mic transmits", () => {
    const base = {
      selfMuted: false,
      selfDeafened: false,
      srvMuted: false,
      srvDeafened: false,
      pushToTalk: false,
      pttHeld: false,
    };
    expect(isTransmitting(base)).toBe(true);
    expect(isTransmitting({ ...base, selfMuted: true })).toBe(false);
    expect(isTransmitting({ ...base, selfDeafened: true })).toBe(false);
    expect(isTransmitting({ ...base, srvMuted: true })).toBe(false);
    expect(isTransmitting({ ...base, pushToTalk: true })).toBe(false);
    expect(isTransmitting({ ...base, pushToTalk: true, pttHeld: true })).toBe(true);
    expect(isTransmitting({ ...base, pushToTalk: true, pttHeld: true, srvMuted: true })).toBe(false);
  });
  it("maps errors to translated keys, 503 to the not-set-up state", () => {
    expect(errorKey(new ApiError(503, "x"))).toEqual({ key: "guild.voice.notConfigured", notConfigured: true });
    expect(errorKey(new ApiError(409, "x")).key).toBe("guild.voice.error.full");
    expect(errorKey(new ApiError(403, "x")).key).toBe("guild.voice.error.forbidden");
    expect(errorKey(new ApiError(429, "x")).key).toBe("guild.voice.error.paused");
    expect(errorKey(new Error("x")).key).toBe("guild.voice.error.generic");
  });
});

// ---- full flow: join -> push -> pull batch -> renegotiate -> voice-ended teardown ----

const prefs = {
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

function fakeMic() {
  const track = { enabled: true, kind: "audio", stop: vi.fn() };
  return {
    track,
    setEnabled: vi.fn((v: boolean) => (track.enabled = v)),
    setInputVolume: vi.fn(),
    setGate: vi.fn(),
    stop: vi.fn(),
    onChange: null as null | ((s: boolean) => void),
  };
}
function fakePlayback() {
  return {
    onSpeaking: null,
    add: vi.fn(),
    remove: vi.fn(),
    setUser: vi.fn(),
    setOutputVolume: vi.fn(),
    setOutputDevice: vi.fn(async () => true),
    setDeafened: vi.fn(),
    stop: vi.fn(),
  };
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

describe("voice store flow", () => {
  let pc: FakePc;
  let mic: ReturnType<typeof fakeMic>;
  let playback: ReturnType<typeof fakePlayback>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let sfuCalls: ReturnType<typeof fakeSfu>["calls"];
  let joinStatus = 200;

  beforeEach(() => {
    vi.useFakeTimers();
    pc = new FakePc();
    const sfu = fakeSfu(pc);
    sfuCalls = sfu.calls;
    mic = fakeMic();
    playback = fakePlayback();
    joinStatus = 200;
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url.endsWith("/voice/join")) {
        if (joinStatus !== 200) return json({ error: "Voice is not set up on this server" }, joinStatus);
        return json({
          sessionId: "sess-me",
          token: "tok",
          expiresAt: Date.now() + 1000,
          state: P("me", "c1"),
          participants: [P("me", "c1"), P("b", "c1"), P("c", "c1")],
        });
      }
      if (url.endsWith("/voice/tracks")) return json(await sfu.handler(body.op, body.body));
      if (url.endsWith("/voice/leave")) return json({ ok: true });
      return json({ error: "unexpected " + url }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    voiceDeps.createContext = (() => ({ close: vi.fn(async () => {}) })) as never;
    voiceDeps.createMic = (async () => mic) as never;
    voiceDeps.createPlayback = (() => playback) as never;
    voiceDeps.createSfu = ((o) => new SfuClient({ ...o, createPc: () => pc as unknown as RTCPeerConnection })) as never;
    voiceDeps.settings = () => prefs;
    voiceDeps.playSound = vi.fn();
    h.sendVoiceSelf.mockClear();
    voiceDeps.sendSelf = h.sendVoiceSelf;
  });
  afterEach(() => {
    resetVoiceForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const emit = (e: GuildEvent) => h.hooks.event.forEach((fn) => fn("g1", e));

  it("joins, pushes, pulls everyone in one batch, renegotiates, and tears down on voice-ended", async () => {
    await joinVoice("c1");
    await vi.advanceTimersByTimeAsync(300);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls[0]).toBe("/api/guilds/g1/voice/join");
    expect(urls.filter((u) => u.endsWith("/voice/tracks"))).toHaveLength(3); // push, pull batch, renegotiate
    expect(sfuCalls.map((c) => c.op)).toEqual(["new", "new", "renegotiate"]);
    const pull = sfuCalls[1].body.tracks as { sessionId: string }[];
    expect(pull.map((t) => t.sessionId).sort()).toEqual(["sess-b", "sess-c"]);
    const tracksBody = JSON.parse(String(fetchMock.mock.calls[1][1].body));
    expect(tracksBody).toMatchObject({ op: "new", channelId: "c1", sessionId: "sess-me", token: "tok" });
    expect(playback.add).toHaveBeenCalledTimes(2);

    pc.setState("connected");
    expect(voiceSnapshot().phase).toBe("connected");

    emit({ type: "voice-ended", channelId: "c1", reason: "kicked" });
    expect(voiceSnapshot().phase).toBe("idle");
    expect(voiceSnapshot().error).toBe("guild.voice.ended.kicked");
    expect(pc.closed).toBe(true);
    expect(playback.stop).toHaveBeenCalled();
    expect(mic.stop).toHaveBeenCalled();
  });

  it("a person joining later is one more pull, and leaving closes that track", async () => {
    await joinVoice("c1");
    await vi.advanceTimersByTimeAsync(300);
    emit({ type: "voice", channelId: "c1", userId: "d", state: P("d", "c1") });
    await vi.advanceTimersByTimeAsync(300);
    const pulls = sfuCalls.filter((c) => c.op === "new" && !c.body.sessionDescription);
    expect(pulls).toHaveLength(2);
    expect(pulls[1].body.tracks).toEqual([{ location: "remote", sessionId: "sess-d", trackName: "audio" }]);
    emit({ type: "voice", channelId: "c1", userId: "d", state: null });
    await vi.advanceTimersByTimeAsync(300);
    expect(sfuCalls.some((c) => c.op === "close")).toBe(true);
    expect(playback.remove).toHaveBeenCalledWith("d");
  });

  it("switching channels reuses the AudioContext instead of leaking a second one", async () => {
    const made: { close: ReturnType<typeof vi.fn> }[] = [];
    voiceDeps.createContext = (() => {
      const c = { close: vi.fn(async () => {}) };
      made.push(c);
      return c;
    }) as never;
    await joinVoice("c1");
    await joinVoice("c2");
    expect(made).toHaveLength(1);
    expect(made[0].close).not.toHaveBeenCalled();
    leaveVoice();
    expect(made[0].close).toHaveBeenCalled();
  });

  it("closing the guild while a join is still in flight cancels it and frees the context and mic", async () => {
    const ctx = { close: vi.fn(async () => {}) };
    voiceDeps.createContext = (() => ctx) as never;
    let release!: () => void;
    voiceDeps.createMic = (() => new Promise((r) => (release = () => r(mic)))) as never;
    const joining = joinVoice("c1");
    expect(voiceSnapshot().phase).toBe("joining");
    h.hooks.close.forEach((fn) => fn("g1"));
    expect(voiceSnapshot().phase).toBe("idle");
    release();
    await joining;
    expect(mic.stop).toHaveBeenCalled();
    expect(ctx.close).toHaveBeenCalled();
    expect(voiceSnapshot().channelId).toBeNull();
  });

  it("forgets per-person choices that are back at the defaults", () => {
    setUserPref("u1", { volume: 150 });
    expect(JSON.parse(localStorage.getItem("relay:voice:users:v1") ?? "{}")).toHaveProperty("u1");
    setUserPref("u1", { volume: 100 });
    expect(JSON.parse(localStorage.getItem("relay:voice:users:v1") ?? "{}")).not.toHaveProperty("u1");
  });

  it("shows the not-set-up state on 503 and keeps no seat", async () => {
    joinStatus = 503;
    await joinVoice("c1");
    expect(voiceSnapshot().notConfigured).toBe(true);
    expect(voiceSnapshot().error).toBe("guild.voice.notConfigured");
    expect(voiceSnapshot().phase).toBe("idle");
    expect(mic.stop).toHaveBeenCalled();
  });

  it("mute and deafen go over the socket; leaving calls the leave route", async () => {
    await joinVoice("c1");
    toggleMute();
    expect(h.sendVoiceSelf).toHaveBeenLastCalledWith({ muted: true, deafened: false });
    expect(mic.track.enabled).toBe(false);
    toggleDeafen();
    expect(h.sendVoiceSelf).toHaveBeenLastCalledWith({ muted: true, deafened: true });
    expect(playback.setDeafened).toHaveBeenLastCalledWith(true);
    toggleMute(); // unmuting while deafened undeafens too
    expect(h.sendVoiceSelf).toHaveBeenLastCalledWith({ muted: false, deafened: false });
    expect(mic.track.enabled).toBe(true);
    leaveVoice();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith("/voice/leave"))).toBe(true);
  });

  it("push-to-talk only flips the local track and NEVER sends anything", async () => {
    voiceDeps.settings = () => ({ ...prefs, pushToTalk: true });
    await joinVoice("c1");
    await vi.advanceTimersByTimeAsync(300);
    h.sendVoiceSelf.mockClear();
    const calls = fetchMock.mock.calls.length;
    // The key handler drives setPttHeld; a real window event goes all the way through.
    const detach = attachPushToTalk(window, () => "KeyV", setPttHeld);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyV" }));
    expect(mic.track.enabled).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyV" }));
    expect(mic.track.enabled).toBe(false);
    for (let i = 0; i < 20; i++) {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyV" }));
      window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyV" }));
    }
    detach();
    expect(h.sendVoiceSelf).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
});

describe("push-to-talk key handling", () => {
  it("ignores keys typed in inputs and releases on blur", () => {
    const changes: boolean[] = [];
    const detach = attachPushToTalk(
      window,
      () => "KeyV",
      (v) => changes.push(v),
    );
    const input = document.createElement("input");
    document.body.append(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyV", bubbles: true }));
    expect(changes).toEqual([]);
    expect(isTypingTarget(input)).toBe(true);
    expect(isTypingTarget(document.createElement("button"))).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyV" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyV", repeat: true }));
    expect(changes).toEqual([true]);
    window.dispatchEvent(new Event("blur"));
    expect(changes).toEqual([true, false]);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyX" }));
    expect(changes).toEqual([true, false]);
    detach();
    input.remove();
  });
});
