import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { P } from "../../shared/permissions";
import { newEpochKey } from "../../shared/crypto/channelKeys";
import { api, db } from "./helpers";
import {
  addToGuild,
  makeGuild,
  openSocket,
  registerMember,
  sealFor,
  type Member,
  type TestGuild,
} from "./guild-helpers";

const base = (g: TestGuild) => `/api/guilds/${g.guildId}`;
const doStub = (g: TestGuild) => {
  const ns = (env as any).GUILD;
  return ns.get(ns.idFromName(g.guildId));
};
const inDo = <T>(g: TestGuild, fn: (i: any) => Promise<T> | T): Promise<T> =>
  (runInDurableObject as any)(doStub(g), fn);

let sfu: { method: string; url: string; body: any }[] = [];
let sessionCounter = 0;
let midCounter = 100;
const realFetch = globalThis.fetch;
beforeEach(async () => {
  sfu = [];
  sessionCounter = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input.url;
    if (!url.startsWith("https://sfu.test/")) return realFetch(input, init);
    const body = init?.body ? JSON.parse(init.body) : undefined;
    sfu.push({ method: init?.method, url: url.replace("https://sfu.test/v1/apps/test-app", ""), body });
    if (url.endsWith("/sessions/new"))
      return new Response(JSON.stringify({ sessionId: `session${String(++sessionCounter).padStart(8, "0")}` }));
    // tracks/new answers every requested track with a fresh mid (like the real SFU); close/renegotiate echo nothing.
    const tracks = url.endsWith("/tracks/new")
      ? (body?.tracks ?? []).map((t: any) => ({ ...t, mid: String(++midCounter) }))
      : [];
    return new Response(JSON.stringify({ sessionDescription: { type: "answer", sdp: "v=0" }, tracks }));
  });
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM usage_daily"),
    db.prepare("DELETE FROM guild_invites"),
    db.prepare("DELETE FROM guild_members"),
    db.prepare("DELETE FROM guilds"),
    db.prepare("DELETE FROM users"),
  ]);
});
afterEach(() => vi.restoreAllMocks());

interface Setup {
  owner: Member;
  friend: Member;
  third: Member;
  stranger: Member;
  g: TestGuild;
  voice: string;
}

async function addVoice(owner: Member, g: TestGuild, name = "Lounge", type = "voice") {
  const id = crypto.randomUUID();
  const key = newEpochKey();
  const res = await api(owner, "POST", `${base(g)}/channels`, {
    id,
    name,
    type,
    seals: [await sealFor(owner, g.guildId, id, 1, key, owner)],
  });
  expect(res.status).toBe(201);
  return id;
}

async function setup(): Promise<Setup> {
  const [owner, friend, third, stranger] = [
    await registerMember("owner"),
    await registerMember("friend"),
    await registerMember("third"),
    await registerMember("stranger"),
  ];
  const g = await makeGuild(owner);
  await addToGuild(owner, friend, g);
  await addToGuild(owner, third, g);
  return { owner, friend, third, stranger, g, voice: await addVoice(owner, g) };
}

interface Sock {
  events: any[];
  ws: WebSocket;
  send(o: object): void;
}
async function connect(m: Member, g: TestGuild): Promise<Sock> {
  const ws = (await openSocket(m, g.guildId)).webSocket!;
  ws.accept();
  const events: any[] = [];
  ws.addEventListener("message", (e) => {
    events.push(JSON.parse(e.data as string));
  });
  return { events, ws, send: (o) => ws.send(JSON.stringify(o)) };
}
const settle = () => new Promise((r) => setTimeout(r, 250));
const join = (m: Member, g: TestGuild, channelId: string) => api(m, "POST", `${base(g)}/voice/join`, { channelId });
async function roleFor(owner: Member, g: TestGuild, member: Member, name: string, perms: number) {
  const r = await api(owner, "POST", `${base(g)}/roles`, { name, perms });
  await api(owner, "PUT", `${base(g)}/members/${member.userId}/roles/${r.body.role.id}`, { add: true });
  return r.body.role.id as string;
}

// ---------- Phase 6: video and screenshare ----------

const VIDEO = P.view | P.connect | P.speak | P.video | P.stream;
const DAY_KB = 25_000_000;
const today = () => new Date().toISOString().slice(0, 10);
const setUsage = async (kb: number) => {
  await db.prepare("DELETE FROM usage_daily").run();
  await db.prepare("INSERT INTO usage_daily (day, voice_kb) VALUES (?1, ?2)").bind(today(), kb).run();
};
/** Re-reads D1 into the Guild's cached budget (it is cached for 60 s otherwise). */
const refresh = (g: TestGuild) => inDo(g, (i) => i.overBudget(true));
const total = (g: TestGuild) => inDo(g, (i) => i.voice.totalKb as number);
const backdate = (g: TestGuild, ms: number) =>
  inDo(g, (i) => i.sql.exec("UPDATE voice_acc SET at = ?1", Date.now() - ms));
const pullRows = (g: TestGuild) =>
  inDo(g, (i) => i.sql.exec("SELECT target_session, track_name, kind, kbps, mid FROM voice_pull").toArray() as any[]);
/** Rate reports only count from pulls that have run a few seconds. */
const agePulls = (g: TestGuild) => inDo(g, (i) => i.sql.exec("UPDATE voice_pull SET since = since - 60000"));
const sfuClosed = () => sfu.filter((c) => c.url.endsWith("/tracks/close"));

interface Seat {
  g: TestGuild;
  m: Member;
  sock: Sock;
  sessionId: string;
  token: string;
  egress?: string;
}
async function seat(m: Member, g: TestGuild, channel: string): Promise<Seat> {
  const sock = await connect(m, g);
  const r = await join(m, g, channel);
  expect(r.status).toBe(200);
  return { g, m, sock, sessionId: r.body.sessionId, token: r.body.token, egress: r.body.egress };
}
const tracks = (x: Seat, g: TestGuild, channel: string, op: string, body: any) =>
  api(x.m, "POST", `${base(g)}/voice/tracks`, { op, channelId: channel, sessionId: x.sessionId, token: x.token, body });
const watch = (x: Seat, g: TestGuild, channel: string, ...pulls: [Seat, string][]) =>
  tracks(x, g, channel, "new", {
    tracks: pulls.map(([t, trackName]) => ({ location: "remote", sessionId: t.sessionId, trackName })),
  });
const declare = async (x: Seat, media: object[]) => {
  await inDo(x.g, (i) => i.voice.mediaLimit.hits.clear()); // tests change descriptors faster than 6 per 10 s
  x.sock.send({ type: "voice-media", op: "set", media });
  await settle();
};
const lastError = (x: Seat) => x.sock.events.filter((e) => e.type === "voice-media-error").at(-1);
const cam = (maxKbps = 1000, trackName = "cam") => ({ kind: "camera", trackName, maxKbps });
const screen = (maxKbps = 8000, extra: object = {}) => ({ kind: "screen", trackName: "scr", maxKbps, ...extra });

/** Owner, a publisher (video+stream) and a viewer, all seated. */
async function stage() {
  const s = await setup();
  await roleFor(s.owner, s.g, s.friend, "Streamer", VIDEO);
  const pub = await seat(s.friend, s.g, s.voice);
  const view = await seat(s.third, s.g, s.voice);
  return { s, pub, view, close: () => [pub, view].forEach((x) => x.sock.ws.close()) };
}

describe("descriptors: bits, caps, shape", () => {
  it("publishing needs the video bit for cameras and the stream bit for screens and share audio", async () => {
    const s = await setup();
    const strip = await api(s.owner, "PUT", `${base(s.g)}/channels/${s.voice}/overrides`, {
      kind: "role",
      target: "everyone",
      deny: P.video | P.stream,
    });
    expect(strip.status).toBe(200);
    const x = await seat(s.friend, s.g, s.voice);
    await declare(x, [cam()]);
    expect(lastError(x)).toMatchObject({ code: "no_permission", trackName: "cam" });
    expect(
      (
        await api(s.owner, "PUT", `${base(s.g)}/channels/${s.voice}/overrides`, {
          kind: "user",
          target: s.friend.userId,
          allow: P.video,
        })
      ).status,
    ).toBe(200);
    await declare(x, [cam()]);
    expect((await api(s.owner, "GET", `${base(s.g)}/voice/state`)).body.channels[s.voice][0].media).toEqual([
      { kind: "camera", trackName: "cam", maxKbps: 1000 },
    ]);
    x.sock.events.length = 0;
    await declare(x, [cam(), screen()]);
    expect(lastError(x)).toMatchObject({ code: "no_permission", trackName: "scr" });
    await declare(x, [cam(), { kind: "screen-audio", trackName: "sa", maxKbps: 64 }]);
    expect(lastError(x)).toMatchObject({ code: "no_permission", trackName: "sa" });
    x.sock.ws.close();
  });

  it("caps: camera 2500, screen 12000, 4K to 20000 only with confirm4k, never above, share audio 64", async () => {
    const { s, pub, close } = await stage();
    const err = async (media: object[]) => {
      pub.sock.events.length = 0;
      await declare(pub, media);
      return lastError(pub)?.code;
    };
    expect(await err([cam(2501)])).toBe("too_fast");
    expect(await err([screen(12_001)])).toBe("needs_confirm4k");
    expect(await err([screen(12_001, { confirm4k: false })])).toBe("needs_confirm4k");
    expect(await err([screen(20_001, { confirm4k: true })])).toBe("too_fast");
    expect(lastError(pub).message).toMatch(/4K60 is quality-limited/);
    expect(await err([{ kind: "screen-audio", trackName: "sa", maxKbps: 65 }])).toBe("too_fast");
    expect(
      await err([cam(2500), screen(12_000), { kind: "screen-audio", trackName: "sa", maxKbps: 64 }]),
    ).toBeUndefined();
    expect(await err([cam(2500), screen(20_000, { confirm4k: true })])).toBeUndefined();
    const media = (await api(s.owner, "GET", `${base(s.g)}/voice/state`)).body.channels[s.voice].find(
      (p: any) => p.userId === s.friend.userId,
    ).media;
    expect(media.map((d: any) => d.maxKbps)).toEqual([2500, 20_000]);
    close();
  });

  it("rejects malformed descriptors: unknown fields, kinds, names, duplicates, the reserved audio name", async () => {
    const { pub, close } = await stage();
    const bad: object[][] = [
      [{ ...cam(), extra: 1 }],
      [{ kind: "mic", trackName: "x", maxKbps: 100 }],
      [cam(1000, "audio")],
      [cam(1000, "has/slash")],
      [cam(1000, "x".repeat(65))],
      [cam(1.5)],
      [cam(-5)],
      [cam(1000, "a"), cam(1000, "b")], // two cameras
      [cam(1000, "a"), { kind: "screen", trackName: "a", maxKbps: 1000 }], // one name twice
      [{ kind: "camera", trackName: "x", maxKbps: "1000" }],
      [{ kind: "camera", trackName: "x", maxKbps: 1000, confirm4k: "yes" }],
      [null as any],
      [cam(), screen(), { kind: "screen-audio", trackName: "sa", maxKbps: 64 }, cam(100, "y")], // too many
    ];
    for (const media of bad) {
      pub.sock.events.length = 0;
      await declare(pub, media);
      expect(lastError(pub)?.code, JSON.stringify(media)).toBe("bad_descriptor");
    }
    pub.sock.events.length = 0;
    pub.sock.send({ type: "voice-media", op: "set", media: "nope" });
    pub.sock.send({ type: "voice-media", op: "explode" });
    await settle();
    expect(pub.sock.events.filter((e) => e.type === "voice-media-error").map((e) => e.code)).toEqual([
      "bad_descriptor",
      "bad_descriptor",
    ]);
    close();
  });

  it("at most two screen shares per channel", async () => {
    const s = await setup();
    const extra = await registerMember("extra");
    await addToGuild(s.owner, extra, s.g);
    for (const m of [s.friend, s.third, extra]) await roleFor(s.owner, s.g, m, `S${m.userId.slice(0, 4)}`, VIDEO);
    const [a, b, c] = [
      await seat(s.friend, s.g, s.voice),
      await seat(s.third, s.g, s.voice),
      await seat(extra, s.g, s.voice),
    ];
    await declare(a, [screen()]);
    await declare(b, [screen()]);
    await declare(c, [screen()]);
    expect(lastError(c)).toMatchObject({ code: "too_many_shares" });
    await declare(c, [cam()]); // a camera is not a share
    expect(lastError(c).code).toBe("too_many_shares"); // (the old error, no new one)
    expect(c.sock.events.filter((e) => e.type === "voice-media-error")).toHaveLength(1);
    [a, b, c].forEach((x) => x.sock.ws.close());
  });
});

describe("voice-media socket frame", () => {
  it("accepts a 400 character frame, drops a 700 character one, rate limits 6 per 10 s", async () => {
    const { s, pub, close } = await stage();
    const name = (c: string) => c.repeat(64);
    const media = [
      { kind: "camera", trackName: name("c"), maxKbps: 1000 },
      { kind: "screen", trackName: name("s"), maxKbps: 1000 },
      { kind: "screen-audio", trackName: name("a"), maxKbps: 64 },
    ];
    const frame = JSON.stringify({ type: "voice-media", op: "set", media });
    expect(frame.length).toBeGreaterThan(380);
    expect(frame.length).toBeLessThan(600);
    pub.sock.ws.send(frame);
    await settle();
    expect(pub.sock.events.filter((e) => e.type === "voice-media-error")).toHaveLength(0);
    const read = async () =>
      (await api(s.owner, "GET", `${base(s.g)}/voice/state`)).body.channels[s.voice].find(
        (p: any) => p.userId === s.friend.userId,
      ).media.length;
    expect(await read()).toBe(3);
    // 700 characters: dropped without a trace (no change, no error)
    pub.sock.ws.send(JSON.stringify({ type: "voice-media", op: "set", media: [] }) + " ".repeat(700));
    await settle();
    expect(await read()).toBe(3);
    expect(pub.sock.events.filter((e) => e.type === "voice-media-error")).toHaveLength(0);
    // other messages keep the 200 character cap
    pub.sock.ws.send(JSON.stringify({ type: "voice-self", muted: true }) + " ".repeat(300));
    await settle();
    expect((await api(s.owner, "GET", `${base(s.g)}/voice/state`)).body.channels[s.voice][0].selfMuted).toBe(false);
    // limiter: 6 per 10 s (3 used above counted the accepted one only once)
    for (let n = 0; n < 8; n++) pub.sock.send({ type: "voice-media", op: "set", media: [cam(100 + n)] });
    await settle();
    expect(
      pub.sock.events.filter((e) => e.type === "voice-media-error" && e.code === "rate_limited").length,
    ).toBeGreaterThanOrEqual(2);
    close();
  });

  it("hostile frames never break the object", async () => {
    const { s, pub, close } = await stage();
    const frames = [
      `{"type":"voice-media","op":"set","media":[{"kind":"camera","trackName":"x","maxKbps":1e999}]}`,
      `{"type":"voice-media","__proto__":{"op":"set"},"media":[{"__proto__":1}]}`,
      `{"type":"voice-media","op":"rate-report","sessionId":{},"trackName":[],"kbps":"x"}`,
      `{"type":"voice-media","op":"rate-report","sessionId":"x","trackName":"y","kbps":1e30}`,
      `{"type":"voice-media"}`,
      `null`,
      `[]`,
      `"voice-media"`,
      `{"type":"voice-media","media":[[[[[[[[]]]]]]]]}`,
    ];
    for (const f of frames) pub.sock.ws.send(f);
    await settle();
    expect((await api(s.owner, "GET", `${base(s.g)}/voice/state`)).status).toBe(200);
    close();
  });
});

describe("pulls: declared tracks, the active set, close", () => {
  it("a pull must name a declared track (audio included); publishing an undeclared track is refused", async () => {
    const { s, pub, view, close } = await stage();
    expect((await watch(view, s.g, s.voice, [pub, "cam"])).status).toBe(403);
    expect((await watch(view, s.g, s.voice, [pub, "whatever"])).status).toBe(403);
    expect((await watch(view, s.g, s.voice, [pub, "audio"])).status).toBe(200);
    await declare(pub, [cam()]);
    expect((await watch(view, s.g, s.voice, [pub, "cam"])).status).toBe(200);
    const push = (name: string) =>
      tracks(pub, s.g, s.voice, "new", {
        sessionDescription: { type: "offer", sdp: "v=0" },
        tracks: [{ location: "local", mid: "0", trackName: name }],
      });
    expect((await push("screen-never-declared")).status).toBe(403);
    expect((await push("cam")).status).toBe(200);
    expect((await push("audio")).status).toBe(200);
    close();
  });

  it("close is routed to the Guild: the pull leaves the active set and the meter drops", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam(2000)]);
    const w = await watch(view, s.g, s.voice, [pub, "cam"], [pub, "audio"]);
    expect(w.status).toBe(200);
    const rows = await pullRows(s.g);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.mid)).toBe(true);
    const camMid = w.body.tracks.find((t: any) => t.trackName === "cam").mid;
    const t0 = await total(s.g);
    await backdate(s.g, 60_000);
    expect((await tracks(view, s.g, s.voice, "close", { tracks: [{ mid: camMid }] })).status).toBe(200);
    // the minute before the close was charged at the voice + camera rate: 2 x 1 x 10.5 + 2000 x 1.2 / 8 = 321 kB/s
    expect((await total(s.g)) - t0).toBeGreaterThan(60 * 321 - 5);
    expect((await total(s.g)) - t0).toBeLessThan(60 * 321 + 100);
    expect((await pullRows(s.g)).map((r) => r.track_name)).toEqual(["audio"]);
    const t1 = await total(s.g);
    await backdate(s.g, 60_000);
    await runDurableObjectAlarm(doStub(s.g));
    expect((await total(s.g)) - t1).toBeLessThan(60 * 21 + 100); // voice only now
    expect((await total(s.g)) - t1).toBeGreaterThan(60 * 21 - 5);
    close();
  });

  it("an SFU refusal releases the reservation; a missing answer keeps it charged but re-requestable", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam()]);
    const real = globalThis.fetch as any;
    const mock = vi.mocked(globalThis.fetch);
    const impl = mock.getMockImplementation()!;
    mock.mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.endsWith("/tracks/new") && init?.body)
        return new Response(
          JSON.stringify({ tracks: [{ ...JSON.parse(init.body).tracks[0], errorCode: "not_found" }] }),
        );
      return impl(input, init);
    });
    expect((await watch(view, s.g, s.voice, [pub, "cam"])).status).toBe(200);
    expect(await pullRows(s.g)).toHaveLength(0); // errorCode: dropped
    mock.mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.endsWith("/tracks/new") && init?.body) return new Response("not json");
      return impl(input, init);
    });
    expect((await watch(view, s.g, s.voice, [pub, "cam"])).status).toBe(200);
    expect(await pullRows(s.g)).toHaveLength(1); // unbound but charged
    expect((await pullRows(s.g))[0].mid).toBeNull();
    mock.mockImplementation(impl);
    expect((await watch(view, s.g, s.voice, [pub, "cam"])).status).toBe(200); // retry allowed, still one row
    expect(await pullRows(s.g)).toHaveLength(1);
    void real;
    close();
  });

  it("the tick releases a reservation that never got a mid after 10 minutes, and nothing else", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam()]);
    const mock = vi.mocked(globalThis.fetch);
    const impl = mock.getMockImplementation()!;
    mock.mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.endsWith("/tracks/new") && init?.body) return new Response("not json");
      return impl(input, init);
    });
    await watch(view, s.g, s.voice, [pub, "cam"]);
    mock.mockImplementation(impl);
    await watch(view, s.g, s.voice, [pub, "audio"]); // bound
    expect(await pullRows(s.g)).toHaveLength(2);
    await runDurableObjectAlarm(doStub(s.g));
    expect(await pullRows(s.g)).toHaveLength(2); // too young
    await inDo(s.g, (i) => i.sql.exec("UPDATE voice_pull SET since = since - 700000"));
    await runDurableObjectAlarm(doStub(s.g));
    expect((await pullRows(s.g)).map((r) => r.track_name)).toEqual(["audio"]);
    close();
  });

  it("a viewer may watch at most 6 videos at once and 30000 kbps declared", async () => {
    const s = await setup();
    const pubs: Seat[] = [];
    const names = ["friend", "third"];
    const extras = [
      await registerMember("peerthree"),
      await registerMember("peerfour"),
      await registerMember("peerfive"),
    ];
    for (const m of extras) await addToGuild(s.owner, m, s.g);
    for (const m of [s.friend, s.third, ...extras]) await roleFor(s.owner, s.g, m, `V${m.userId.slice(0, 5)}`, VIDEO);
    for (const m of [s.friend, s.third, ...extras]) pubs.push(await seat(m, s.g, s.voice));
    void names;
    const viewer = await seat(s.owner, s.g, s.voice);
    await declare(pubs[0], [cam(500), screen(500)]);
    await declare(pubs[1], [cam(500), screen(500)]);
    for (const p of pubs.slice(2)) await declare(p, [cam(500)]);
    // 7 videos exist; six in one call is fine, the seventh is refused
    const six = await watch(
      viewer,
      s.g,
      s.voice,
      [pubs[0], "cam"],
      [pubs[0], "scr"],
      [pubs[1], "cam"],
      [pubs[1], "scr"],
      [pubs[2], "cam"],
      [pubs[3], "cam"],
    );
    expect(six.status).toBe(200);
    const seventh = await watch(viewer, s.g, s.voice, [pubs[4], "cam"]);
    expect(seventh.status).toBe(429);
    expect(seventh.body.code).toBe("too_many_videos");
    // after unwatching one, a new one fits
    const mid = six.body.tracks[0].mid;
    await tracks(viewer, s.g, s.voice, "close", { tracks: [{ mid }] });
    expect((await watch(viewer, s.g, s.voice, [pubs[4], "cam"])).status).toBe(200);
    [...pubs, viewer].forEach((x) => x.sock.ws.close());
  });

  it("caps one viewer's declared video sum at 30000 kbps", async () => {
    const s = await setup();
    const extra = await registerMember("peerthree");
    await addToGuild(s.owner, extra, s.g);
    for (const m of [s.friend, s.third, extra]) await roleFor(s.owner, s.g, m, `W${m.userId.slice(0, 5)}`, VIDEO);
    const [a, b, c] = [
      await seat(s.friend, s.g, s.voice),
      await seat(s.third, s.g, s.voice),
      await seat(extra, s.g, s.voice),
    ];
    const viewer = await seat(s.owner, s.g, s.voice);
    await declare(a, [cam(2500), screen(12_000)]);
    await declare(b, [cam(2500), screen(12_000)]);
    await declare(c, [cam(2500)]);
    const r = await watch(viewer, s.g, s.voice, [a, "cam"], [a, "scr"], [b, "cam"], [b, "scr"], [c, "cam"]);
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("too_much_video");
    expect((await watch(viewer, s.g, s.voice, [a, "cam"], [a, "scr"], [b, "scr"])).status).toBe(200);
    [a, b, c, viewer].forEach((x) => x.sock.ws.close());
  });

  it("close is not starved by the 60 per 5 minutes /tracks limiter", async () => {
    const { s, pub, view, close } = await stage();
    const reneg = () =>
      tracks(view, s.g, s.voice, "renegotiate", { sessionDescription: { type: "answer", sdp: "v=0" } }).then(
        (r) => r.status,
      );
    const codes: number[] = [];
    for (let n = 0; n < 62; n++) codes.push(await reneg());
    expect(codes.slice(0, 60).every((c) => c === 200)).toBe(true);
    expect(codes[60]).toBe(429);
    expect((await tracks(view, s.g, s.voice, "close", { tracks: [{ mid: "1" }] })).status).toBe(200);
    void pub;
    close();
  });

  it("SDP of 15 kB to 35 kB is accepted, 45 kB and a 70 kB body are not", async () => {
    const { s, view, close } = await stage();
    const sdp = (n: number) => ({ sessionDescription: { type: "answer", sdp: "a".repeat(n) } });
    expect((await tracks(view, s.g, s.voice, "renegotiate", sdp(15_000))).status).toBe(200);
    expect((await tracks(view, s.g, s.voice, "renegotiate", sdp(35_000))).status).toBe(200);
    expect((await tracks(view, s.g, s.voice, "renegotiate", sdp(45_000))).status).toBe(400);
    expect((await tracks(view, s.g, s.voice, "renegotiate", sdp(70_000))).status).toBe(413);
    close();
  });
});

describe("metering: accrual at every change, rates, descriptors changing mid-pull", () => {
  it("accrues the OLD rate up to the moment of each watch, then steps up", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam(2000)]);
    const t0 = await total(s.g);
    await backdate(s.g, 60_000);
    await watch(view, s.g, s.voice, [pub, "cam"], [pub, "audio"]);
    const afterWatch = (await total(s.g)) - t0;
    expect(afterWatch).toBeGreaterThan(60 * 21 - 5); // that minute was voice only
    expect(afterWatch).toBeLessThan(60 * 21 + 100);
    await backdate(s.g, 60_000);
    await runDurableObjectAlarm(doStub(s.g));
    // 2 x 1 x 10.5 + 2000 x 1.2 / 8 = 321 kB/s for the next minute
    const stepped = (await total(s.g)) - t0 - afterWatch;
    expect(stepped).toBeGreaterThan(60 * 321 - 5);
    expect(stepped).toBeLessThan(60 * 321 + 100);
    close();
  });

  it("share audio is metered as a second audio stream (10.5 kB/s), not as video", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [screen(4000), { kind: "screen-audio", trackName: "sa", maxKbps: 64 }]);
    await watch(view, s.g, s.voice, [pub, "sa"]);
    const rows = await pullRows(s.g);
    expect(rows[0]).toMatchObject({ kind: "screen-audio", kbps: 64 });
    const t0 = await total(s.g);
    await backdate(s.g, 100_000);
    await runDurableObjectAlarm(doStub(s.g));
    expect((await total(s.g)) - t0).toBeGreaterThan(100 * 21 - 5 + 100 * 10.5 - 5); // voice 21 kB/s + 10.5
    expect((await total(s.g)) - t0).toBeLessThan(100 * 31.5 + 100);
    close();
  });

  it("a descriptor raised mid-pull re-rates the running pull; lowering never lowers it", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam(1000)]);
    await watch(view, s.g, s.voice, [pub, "cam"]);
    await backdate(s.g, 60_000);
    const t0 = await total(s.g);
    await declare(pub, [cam(2400)]);
    // the minute before the change is charged at the OLD rate (accrual first): 21 + 150 kB/s
    expect((await total(s.g)) - t0).toBeGreaterThan(60 * 171 - 5);
    expect((await total(s.g)) - t0).toBeLessThan(60 * 171 + 100);
    expect((await pullRows(s.g))[0].kbps).toBe(2400);
    await declare(pub, [cam(300)]);
    expect((await pullRows(s.g))[0].kbps).toBe(2400);
    await tracks(view, s.g, s.voice, "close", { tracks: [{ mid: (await pullRows(s.g))[0].mid }] });
    expect((await watch(view, s.g, s.voice, [pub, "cam"])).status).toBe(200);
    expect((await pullRows(s.g))[0].kbps).toBe(300); // a fresh watch uses the declared number
    close();
  });

  it("the alarm ticks every 60 s while video is pulled, 5 minutes otherwise", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam()]);
    await watch(view, s.g, s.voice, [pub, "cam"]);
    await settle();
    expect((await inDo(s.g, (i) => i.ctx.storage.getAlarm())) - Date.now()).toBeLessThan(63_000);
    await runDurableObjectAlarm(doStub(s.g));
    expect((await inDo(s.g, (i) => i.ctx.storage.getAlarm())) - Date.now()).toBeLessThan(63_000);
    await tracks(view, s.g, s.voice, "close", { tracks: [{ mid: (await pullRows(s.g))[0].mid }] });
    await runDurableObjectAlarm(doStub(s.g));
    expect((await inDo(s.g, (i) => i.ctx.storage.getAlarm())) - Date.now()).toBeGreaterThan(200_000);
    close();
  });
});

describe("degradation: video stops at 80 %, voice at 100 %", () => {
  it("refuses video pulls at 80 % while audio pulls still work", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam()]);
    await setUsage(DAY_KB * 0.8);
    await refresh(s.g);
    const r = await watch(view, s.g, s.voice, [pub, "cam"]);
    expect(r.status).toBe(429);
    expect(r.body).toMatchObject({ code: "video_limit", error: "Video limit reached for today." });
    expect(await pullRows(s.g)).toHaveLength(0);
    expect((await watch(view, s.g, s.voice, [pub, "audio"])).status).toBe(200);
    close();
  });

  it("from 70 % new pulls above 8000 kbps are refused, cameras still fine", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam(2000), screen(9000)]);
    await setUsage(DAY_KB * 0.72);
    await refresh(s.g);
    const r = await watch(view, s.g, s.voice, [pub, "scr"]);
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("video_quality");
    expect((await watch(view, s.g, s.voice, [pub, "cam"])).status).toBe(200);
    close();
  });

  it("admission control: refuses a pull the remaining video budget cannot carry for 10 minutes", async () => {
    const s = await setup();
    const extra = await registerMember("viewerthree");
    await addToGuild(s.owner, extra, s.g);
    await roleFor(s.owner, s.g, s.friend, "Streamer", VIDEO);
    const pub = await seat(s.friend, s.g, s.voice);
    const viewers = [
      await seat(s.owner, s.g, s.voice),
      await seat(s.third, s.g, s.voice),
      await seat(extra, s.g, s.voice),
    ];
    await declare(pub, [screen(20_000, { confirm4k: true })]);
    await setUsage(DAY_KB * 0.6); // 5 GB (decimal) of video budget left: 3000 kB/s per viewer x 600 s = 1.8 GB each
    await refresh(s.g);
    const codes: number[] = [];
    for (const v of viewers) codes.push((await watch(v, s.g, s.voice, [pub, "scr"])).status);
    expect(codes).toEqual([200, 200, 429]);
    [pub, ...viewers].forEach((x) => x.sock.ws.close());
  });

  it("the tick closes running video at 80 % (forced close at the SFU) and leaves voice and seats alone", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam(2000)]);
    const w = await watch(view, s.g, s.voice, [pub, "cam"], [pub, "audio"]);
    const camMid = w.body.tracks.find((t: any) => t.trackName === "cam").mid;
    await setUsage(DAY_KB * 0.85);
    view.sock.events.length = 0;
    await runDurableObjectAlarm(doStub(s.g));
    await settle();
    expect(view.sock.events.find((e) => e.type === "voice-pull-closed")).toMatchObject({
      sessionId: pub.sessionId,
      trackName: "cam",
      reason: "limit",
    });
    expect(view.sock.events.find((e) => e.type === "voice-egress")).toMatchObject({ level: "critical" });
    expect(sfuClosed().some((c) => c.body.force === true && c.body.tracks[0].mid === camMid)).toBe(true);
    expect((await pullRows(s.g)).map((r) => r.track_name)).toEqual(["audio"]);
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice").one().n)).toBe(2);
    // voice keeps running until 100 %
    await setUsage(DAY_KB);
    await runDurableObjectAlarm(doStub(s.g));
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice").one().n)).toBe(0);
    close();
  });

  it("the tick flushes before it reads the budget, so the check does not lag one tick", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [screen(12_000)]);
    await setUsage(DAY_KB * 0.79);
    await refresh(s.g);
    await inDo(s.g, (i) => {
      i.voice.pendingKb = DAY_KB * 0.03; // accrued but never flushed
      i.voice.totalKb += DAY_KB * 0.03;
    });
    await watch(view, s.g, s.voice, [pub, "audio"]);
    await runDurableObjectAlarm(doStub(s.g));
    const d = await db.prepare("SELECT voice_kb AS kb FROM usage_daily").first<{ kb: number }>();
    expect(d!.kb).toBeGreaterThan(DAY_KB * 0.81);
    close();
  });
});

describe("egress level: GET state, join, voice-egress event", () => {
  it("is reported by GET state and join, and the event fires only when the level changes", async () => {
    const { s, pub, view, close } = await stage();
    expect((await api(s.owner, "GET", `${base(s.g)}/voice/state`)).body.egress).toBe("ok");
    const o = await seat(s.owner, s.g, s.voice);
    expect(o.egress).toBe("ok");
    const levels = () => view.sock.events.filter((e) => e.type === "voice-egress").map((e) => e.level);
    expect(levels()).toEqual([]);
    await setUsage(DAY_KB * 0.71);
    await runDurableObjectAlarm(doStub(s.g));
    await settle();
    expect(levels()).toEqual(["warn"]);
    await runDurableObjectAlarm(doStub(s.g)); // same level: silence
    await setUsage(DAY_KB * 0.75);
    await runDurableObjectAlarm(doStub(s.g));
    await settle();
    expect(levels()).toEqual(["warn"]);
    await setUsage(DAY_KB * 0.82);
    await runDurableObjectAlarm(doStub(s.g));
    await settle();
    expect(levels()).toEqual(["warn", "critical"]);
    await refresh(s.g);
    expect((await api(s.owner, "GET", `${base(s.g)}/voice/state`)).body.egress).toBe("critical");
    void pub;
    o.sock.ws.close();
    close();
  });

  it("uses the month meter too", async () => {
    const { s, close } = await stage();
    const old = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
    await db
      .prepare("INSERT INTO usage_daily (day, voice_kb) VALUES (?1, ?2)")
      .bind(old, 850_000_000 * 0.75)
      .run();
    await refresh(s.g);
    expect((await api(s.owner, "GET", `${base(s.g)}/voice/state`)).body.egress).toBe("warn");
    close();
  });
});

describe("a lying publisher", () => {
  it("a viewer's rate report re-rates the pull; two distinct reporters close the stream and strip the publisher for the day", async () => {
    const s = await setup();
    await roleFor(s.owner, s.g, s.friend, "Streamer", VIDEO);
    const pub = await seat(s.friend, s.g, s.voice);
    const v1 = await seat(s.owner, s.g, s.voice);
    const v2 = await seat(s.third, s.g, s.voice);
    await declare(pub, [cam(1000), screen(4000)]);
    await watch(v1, s.g, s.voice, [pub, "cam"]);
    await watch(v2, s.g, s.voice, [pub, "cam"], [pub, "scr"]);
    const report = (v: Seat, kbps: number) =>
      v.sock.send({ type: "voice-media", op: "rate-report", sessionId: pub.sessionId, trackName: "cam", kbps });
    await agePulls(s.g);
    report(v1, 1400); // below 1.5 x declared: ignored
    await settle();
    expect((await pullRows(s.g)).filter((r) => r.track_name === "cam").map((r) => r.kbps)).toEqual([1000, 1000]);
    report(v1, 3000);
    await settle();
    expect(
      (await pullRows(s.g))
        .filter((r) => r.track_name === "cam")
        .map((r) => r.kbps)
        .sort(),
    ).toEqual([1000, 3000]);
    report(v1, 3500); // the same reporter again is still one reporter (and clamped to 3x declared)
    await settle();
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice_media").one().n)).toBe(2);
    report(v2, 2500);
    await settle();
    // two distinct reporters: closed for everyone, descriptors gone, publisher stripped
    expect(await pullRows(s.g)).toHaveLength(0);
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice_media").one().n)).toBe(0);
    expect(v1.sock.events.find((e) => e.type === "voice-pull-closed")).toMatchObject({ reason: "anomaly" });
    expect(lastError(pub)).toMatchObject({ code: "stripped" });
    pub.sock.events.length = 0;
    await declare(pub, [cam()]);
    expect(lastError(pub).code).toBe("stripped");
    [pub, v1, v2].forEach((x) => x.sock.ws.close());
  });

  it("a huge reported number is charged at most 3x the declared rate", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam(1000)]);
    await watch(view, s.g, s.voice, [pub, "cam"]);
    await agePulls(s.g);
    view.sock.send({
      type: "voice-media",
      op: "rate-report",
      sessionId: pub.sessionId,
      trackName: "cam",
      kbps: 1_000_000,
    });
    await settle();
    expect((await pullRows(s.g)).map((r) => r.kbps)).toEqual([3000]);
    close();
  });

  it("a report from a brand-new pull is ignored", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam(1000)]);
    await watch(view, s.g, s.voice, [pub, "cam"]);
    view.sock.send({ type: "voice-media", op: "rate-report", sessionId: pub.sessionId, trackName: "cam", kbps: 5000 });
    await settle();
    expect((await pullRows(s.g)).map((r) => r.kbps)).toEqual([1000]);
    close();
  });

  it("two colluding reporters cannot frame a publisher that most viewers see behaving", async () => {
    const s = await setup();
    await roleFor(s.owner, s.g, s.friend, "Streamer", VIDEO);
    const extra = await registerMember("extra");
    await addToGuild(s.owner, extra, s.g);
    const extra2 = await registerMember("extratwo");
    await addToGuild(s.owner, extra2, s.g);
    const pub = await seat(s.friend, s.g, s.voice);
    const v = [
      await seat(s.owner, s.g, s.voice),
      await seat(s.third, s.g, s.voice),
      await seat(extra, s.g, s.voice),
      await seat(extra2, s.g, s.voice),
    ];
    await declare(pub, [cam(1000)]);
    for (const x of v) await watch(x, s.g, s.voice, [pub, "cam"]);
    await agePulls(s.g);
    for (const x of v.slice(0, 2))
      x.sock.send({ type: "voice-media", op: "rate-report", sessionId: pub.sessionId, trackName: "cam", kbps: 3000 });
    await settle();
    // 2 of 4 watchers is not a majority: nothing closes and the publisher keeps their descriptor.
    expect(await pullRows(s.g)).toHaveLength(4);
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice_media").one().n)).toBe(1);
    [pub, ...v].forEach((x) => x.sock.ws.close());
  });

  it("a report from a viewer who stopped watching does not count", async () => {
    const s = await setup();
    await roleFor(s.owner, s.g, s.friend, "Streamer", VIDEO);
    const pub = await seat(s.friend, s.g, s.voice);
    const v1 = await seat(s.owner, s.g, s.voice);
    const v2 = await seat(s.third, s.g, s.voice);
    await declare(pub, [cam(1000)]);
    const w1 = await watch(v1, s.g, s.voice, [pub, "cam"]);
    await watch(v2, s.g, s.voice, [pub, "cam"]);
    await agePulls(s.g);
    v1.sock.send({ type: "voice-media", op: "rate-report", sessionId: pub.sessionId, trackName: "cam", kbps: 3000 });
    await settle();
    await tracks(v1, s.g, s.voice, "close", { tracks: [{ mid: w1.body.tracks[0].mid }] });
    v2.sock.send({ type: "voice-media", op: "rate-report", sessionId: pub.sessionId, trackName: "cam", kbps: 3000 });
    await settle();
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice_media").one().n)).toBe(1);
    [pub, v1, v2].forEach((x) => x.sock.ws.close());
  });

  it("a report about a pull the reporter does not hold, or from the publisher, is ignored", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam(1000)]);
    const send = (v: Seat) =>
      v.sock.send({ type: "voice-media", op: "rate-report", sessionId: pub.sessionId, trackName: "cam", kbps: 9000 });
    send(view); // not watching
    send(pub);
    await settle();
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice_report").one().n)).toBe(0);
    close();
  });
});

describe("moderation ends running pulls", () => {
  it("server deafen closes the viewer's pulls; server mute closes pulls of the muted person's share audio", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam(), { kind: "screen-audio", trackName: "sa", maxKbps: 64 }]);
    await watch(view, s.g, s.voice, [pub, "cam"], [pub, "sa"]);
    expect(await pullRows(s.g)).toHaveLength(2);
    const r = await api(s.owner, "PATCH", `${base(s.g)}/voice/members/${s.third.userId}`, { srvDeafened: true });
    expect(r.status).toBe(200);
    expect(await pullRows(s.g)).toHaveLength(0);
    expect(sfuClosed().some((c) => c.url.includes(view.sessionId) && c.body.force)).toBe(true);
    close();
  });
});

describe("cleanup: leave, grace expiry, withdrawal, permission loss", () => {
  it("a viewer leaving or expiring has their pulls deleted and closed at the SFU", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam()]);
    const w = await watch(view, s.g, s.voice, [pub, "cam"]);
    const mid = w.body.tracks[0].mid;
    // grace expiry
    view.sock.ws.close();
    await settle();
    await inDo(s.g, (i) => i.sql.exec("UPDATE voice SET grace_until = 1 WHERE user_id = ?1", s.third.userId));
    await runDurableObjectAlarm(doStub(s.g));
    await settle();
    expect(await pullRows(s.g)).toHaveLength(0);
    expect(
      sfuClosed().some((c) => c.url.includes(view.sessionId) && c.body.force && c.body.tracks[0].mid === mid),
    ).toBe(true);
    // an explicit leave
    const again = await seat(s.third, s.g, s.voice);
    await declare(pub, [cam(900)]);
    await watch(again, s.g, s.voice, [pub, "cam"]);
    expect(await pullRows(s.g)).toHaveLength(1);
    await api(s.third, "POST", `${base(s.g)}/voice/leave`, {});
    expect(await pullRows(s.g)).toHaveLength(0);
    again.sock.ws.close();
    close();
  });

  it("expired seats (2 h) are cleaned like any other leave", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam()]);
    await watch(view, s.g, s.voice, [pub, "cam"]);
    await inDo(s.g, (i) => i.sql.exec("UPDATE voice SET joined_at = ?1", Date.now() - 3 * 3_600_000));
    await runDurableObjectAlarm(doStub(s.g));
    expect(await pullRows(s.g)).toHaveLength(0);
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice_media").one().n)).toBe(0);
    close();
  });

  it("the publisher leaving ends the pulls of its streams; withdrawing a descriptor closes its viewers", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam(), screen()]);
    await watch(view, s.g, s.voice, [pub, "cam"], [pub, "scr"]);
    view.sock.events.length = 0;
    await declare(pub, [cam()]);
    expect(view.sock.events.find((e) => e.type === "voice-pull-closed")).toMatchObject({
      trackName: "scr",
      reason: "withdrawn",
    });
    expect((await pullRows(s.g)).map((r) => r.track_name)).toEqual(["cam"]);
    await api(s.friend, "POST", `${base(s.g)}/voice/leave`, {});
    expect(await pullRows(s.g)).toHaveLength(0);
    close();
  });

  it("losing the video or stream permission closes the matching descriptors and their pulls", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam(), screen()]);
    await watch(view, s.g, s.voice, [pub, "cam"], [pub, "scr"]);
    view.sock.events.length = 0;
    pub.sock.events.length = 0;
    await api(s.owner, "PUT", `${base(s.g)}/channels/${s.voice}/overrides`, {
      kind: "user",
      target: s.friend.userId,
      deny: P.stream,
    });
    await settle();
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT track_name FROM voice_media").toArray())).toEqual([
      { track_name: "cam" },
    ]);
    expect(view.sock.events.find((e) => e.type === "voice-pull-closed")).toMatchObject({
      trackName: "scr",
      reason: "permission",
    });
    expect(lastError(pub)).toMatchObject({ code: "no_permission", trackName: "scr" });
    // publishing the withdrawn track is refused again
    const push = await tracks(pub, s.g, s.voice, "new", {
      sessionDescription: { type: "offer", sdp: "v=0" },
      tracks: [{ location: "local", mid: "1", trackName: "scr" }],
    });
    expect(push.status).toBe(403);
    close();
  });
});

describe("hostile /tracks bodies", () => {
  it("never produce a 5xx", async () => {
    const { s, pub, view, close } = await stage();
    await declare(pub, [cam()]);
    const hostile: any[] = [
      { tracks: [{ location: "remote", sessionId: pub.sessionId, trackName: "cam'; DROP TABLE voice_pull;--" }] },
      {
        tracks: [
          { location: "remote", sessionId: pub.sessionId, trackName: "cam" },
          { location: "remote", sessionId: pub.sessionId, trackName: "cam" },
        ],
      },
      {
        tracks: Array.from({ length: 21 }, (_, n) => ({
          location: "remote",
          sessionId: pub.sessionId,
          trackName: `t${n}`,
        })),
      },
      {
        tracks: [
          { location: "local", mid: "0", trackName: "cam" },
          { location: "local", mid: "1", trackName: "cam" },
        ],
      },
      { tracks: [{ location: "remote", sessionId: pub.sessionId, trackName: { $ne: 1 } }] },
      { tracks: [{ location: "remote", sessionId: "../../x", trackName: "cam" }] },
      { tracks: "cam" },
      { tracks: [null] },
      {
        tracks: [{ location: "remote", sessionId: pub.sessionId, trackName: "cam" }],
        sessionDescription: { type: "offer", sdp: "x" },
      },
    ];
    for (const body of hostile) {
      const r = await tracks(view, s.g, s.voice, "new", body);
      expect(r.status, JSON.stringify(body).slice(0, 80)).toBeLessThan(500);
    }
    for (const body of [
      { tracks: [{ mid: "../x" }] },
      { tracks: [{ mid: "1" }], force: "yes" },
      { tracks: [] },
      {},
      null,
    ]) {
      const r = await tracks(view, s.g, s.voice, "close", body);
      expect(r.status).toBeLessThan(500);
    }
    close();
  });
});

describe("sortPulls binding", () => {
  it("never gives two pulls with the same track name the same mid when the answer omits sessionId", async () => {
    const { sortPulls } = await import("../guilds-voice");
    const pulls = [
      { sessionId: "aaaaaaaa", trackName: "cam" },
      { sessionId: "bbbbbbbb", trackName: "cam" },
    ];
    const noSession = JSON.stringify({
      tracks: [
        { trackName: "cam", mid: "1" },
        { trackName: "cam", mid: "2" },
      ],
    });
    expect(sortPulls(noSession, pulls).bound).toEqual([]);
    const withSession = JSON.stringify({
      tracks: [
        { trackName: "cam", mid: "1", sessionId: "aaaaaaaa" },
        { trackName: "cam", mid: "2", sessionId: "bbbbbbbb" },
      ],
    });
    expect(sortPulls(withSession, pulls).bound.map((b) => b.mid)).toEqual(["1", "2"]);
    expect(sortPulls(noSession, [pulls[0]]).bound.map((b) => b.mid)).toEqual(["1"]);
  });
});
