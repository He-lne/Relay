import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { P } from "../../shared/permissions";
import { newEpochKey } from "../../shared/crypto/channelKeys";
import { resetUsageCache } from "../usage";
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
import worker from "../index";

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
const settle = () => new Promise((r) => setTimeout(r, 80));
const join = (m: Member, g: TestGuild, channelId: string) => api(m, "POST", `${base(g)}/voice/join`, { channelId });
async function roleFor(owner: Member, g: TestGuild, member: Member, name: string, perms: number) {
  const r = await api(owner, "POST", `${base(g)}/roles`, { name, perms });
  await api(owner, "PUT", `${base(g)}/members/${member.userId}/roles/${r.body.role.id}`, { add: true });
  return r.body.role.id as string;
}

describe("voice join and leave", () => {
  it("joins a voice channel over the open socket and tells the others", async () => {
    const s = await setup();
    const a = await connect(s.owner, s.g);
    const b = await connect(s.friend, s.g);
    const res = await join(s.friend, s.g, s.voice);
    expect(res.status).toBe(200);
    expect(res.body.sessionId).toMatch(/^session/);
    expect(res.body.token).toContain(".");
    expect(res.body.participants).toHaveLength(1);
    expect(res.body.state).toMatchObject({ userId: s.friend.userId, selfMuted: false, srvMuted: false });
    await settle();
    expect(a.events.find((e) => e.type === "voice")).toMatchObject({
      channelId: s.voice,
      userId: s.friend.userId,
      state: { sessionId: res.body.sessionId },
    });
    expect((await api(s.owner, "GET", `${base(s.g)}/voice/state`)).body.channels[s.voice]).toHaveLength(1);
    expect((await api(s.friend, "POST", `${base(s.g)}/voice/leave`, {})).status).toBe(200);
    await settle();
    expect(a.events.filter((e) => e.type === "voice").at(-1).state).toBeNull();
    a.ws.close();
    b.ws.close();
  });

  it("needs an open server socket, a voice channel, view and connect; outsiders get 404", async () => {
    const s = await setup();
    expect((await join(s.friend, s.g, s.voice)).status).toBe(409);
    const sock = await connect(s.friend, s.g);
    expect((await join(s.friend, s.g, s.g.channelId)).status).toBe(400);
    expect((await join(s.stranger, s.g, s.voice)).status).toBe(404);
    expect((await api(s.stranger, "GET", `${base(s.g)}/voice/state`)).status).toBe(404);
    expect((await api(s.stranger, "POST", `${base(s.g)}/voice/tracks`, {})).status).toBe(404);
    expect((await join(s.friend, s.g, crypto.randomUUID())).status).toBe(404);
    await api(s.owner, "PUT", `${base(s.g)}/channels/${s.voice}/overrides`, {
      kind: "user",
      target: s.friend.userId,
      deny: P.connect,
    });
    expect((await join(s.friend, s.g, s.voice)).status).toBe(403);
    sock.ws.close();
  });

  it("answers 503 when voice is not configured", async () => {
    const s = await setup();
    const sock = await connect(s.friend, s.g);
    const res = await (worker.fetch as (...a: unknown[]) => Promise<Response>)(
      new Request(`https://relay.test${base(s.g)}/voice/join`, {
        method: "POST",
        headers: {
          Origin: "https://relay.test",
          "Content-Type": "application/json",
          Cookie: s.friend.cookie,
          "CF-Connecting-IP": s.friend.ip,
        },
        body: JSON.stringify({ channelId: s.voice }),
      }) as never,
      { ...env, REALTIME_APP_ID: undefined } as never,
      { waitUntil() {}, passThroughOnException() {} } as never,
    );
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).error).toBe("Voice is not set up on this server");
    sock.ws.close();
  });

  it("holds at most 10 people per channel", async () => {
    const s = await setup();
    const sock = await connect(s.friend, s.g);
    await inDo(s.g, (i) => {
      for (let n = 0; n < 10; n++)
        i.sql.exec(
          "INSERT INTO voice (user_id, channel_id, session_id, joined_at) VALUES (?1, ?2, ?3, ?4)",
          `ghost${n}`,
          s.voice,
          `ghostsession${n}`,
          Date.now(),
        );
    });
    const res = await join(s.friend, s.g, s.voice);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/full/);
    sock.ws.close();
  });

  it("speak permission decides forced mute, and losing connect removes the seat", async () => {
    const s = await setup();
    await api(s.owner, "PUT", `${base(s.g)}/channels/${s.voice}/overrides`, {
      kind: "user",
      target: s.friend.userId,
      deny: P.speak,
    });
    const a = await connect(s.owner, s.g);
    const f = await connect(s.friend, s.g);
    const res = await join(s.friend, s.g, s.voice);
    expect(res.body.state.srvMuted).toBe(true);
    await api(s.owner, "PUT", `${base(s.g)}/channels/${s.voice}/overrides`, {
      kind: "user",
      target: s.friend.userId,
      deny: P.connect | P.speak,
    });
    await settle();
    expect((await api(s.owner, "GET", `${base(s.g)}/voice/state`)).body.channels[s.voice]).toBeUndefined();
    expect(f.events.some((e) => e.type === "voice-ended" && e.reason === "removed")).toBe(true);
    a.ws.close();
    f.ws.close();
  });

  it("kicking removes the seat", async () => {
    const s = await setup();
    const f = await connect(s.friend, s.g);
    await join(s.friend, s.g, s.voice);
    expect((await api(s.owner, "DELETE", `${base(s.g)}/members/${s.friend.userId}`)).status).toBe(200);
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice").one().n)).toBe(0);
    f.ws.close();
  });
});

describe("self mute and deafen over the socket", () => {
  it("is relayed from the bound socket only, validated and throttled", async () => {
    const s = await setup();
    const a = await connect(s.owner, s.g);
    const f1 = await connect(s.friend, s.g);
    await join(s.friend, s.g, s.voice);
    const f2 = await connect(s.friend, s.g); // a second tab: not the call socket
    f2.send({ type: "voice-self", muted: true });
    await settle();
    expect(a.events.filter((e) => e.type === "voice" && e.state?.selfMuted)).toHaveLength(0);
    f1.send({ type: "voice-self", muted: "yes" });
    f1.send({ type: "voice-self" });
    f1.send({ type: "voice-self", muted: true, deafened: true });
    await settle();
    const last = a.events.filter((e) => e.type === "voice").at(-1);
    expect(last.state).toMatchObject({ selfMuted: true, selfDeafened: true });
    for (let n = 0; n < 20; n++) f1.send({ type: "voice-self", muted: n % 2 === 0 });
    await settle();
    expect(a.events.filter((e) => e.type === "voice").length).toBeLessThan(10);
    [a, f1, f2].forEach((x) => x.ws.close());
  });

  it("closing one tab keeps the seat and hands the call to the other", async () => {
    const s = await setup();
    const f1 = await connect(s.friend, s.g);
    const f2 = await connect(s.friend, s.g);
    await join(s.friend, s.g, s.voice);
    f2.ws.close(); // newest socket held the call
    await settle();
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT grace_until AS g FROM voice").one().g)).toBeNull();
    f1.send({ type: "voice-self", muted: true });
    await settle();
    const st = await api(s.friend, "GET", `${base(s.g)}/voice/state`);
    expect(st.body.channels[s.voice][0].selfMuted).toBe(true);
    f1.ws.close();
  });
});

describe("grace period, ghosts and the single alarm", () => {
  it("a dropped socket keeps its seat for the grace period, a reconnect keeps it, expiry drops it", async () => {
    const s = await setup();
    const f1 = await connect(s.friend, s.g);
    await join(s.friend, s.g, s.voice);
    f1.ws.close();
    await settle();
    const grace = await inDo(s.g, (i) => i.sql.exec("SELECT grace_until AS g FROM voice").one().g);
    expect(grace).toBeGreaterThan(Date.now());
    expect(await inDo(s.g, (i) => i.ctx.storage.getAlarm())).not.toBeNull();
    const f2 = await connect(s.friend, s.g); // reconnect: the seat is kept
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT grace_until AS g FROM voice").one().g)).toBeNull();
    f2.ws.close();
    await settle();
    await inDo(s.g, (i) => i.sql.exec("UPDATE voice SET grace_until = 1"));
    await runDurableObjectAlarm(doStub(s.g));
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice").one().n)).toBe(0);
  });

  it("rows older than 2 hours are swept and an empty guild stops ticking", async () => {
    const s = await setup();
    const f = await connect(s.friend, s.g);
    await join(s.friend, s.g, s.voice);
    await inDo(s.g, (i) => i.sql.exec("UPDATE voice SET joined_at = ?1", Date.now() - 3 * 3_600_000));
    await runDurableObjectAlarm(doStub(s.g));
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice").one().n)).toBe(0);
    expect(await inDo(s.g, (i) => i.ctx.storage.getAlarm())).toBeNull();
    f.ws.close();
  });

  it("one alarm: the earlier of upload and voice deadlines wins", async () => {
    const s = await setup();
    const f = await connect(s.friend, s.g);
    await inDo(s.g, (i) => i.ctx.storage.setAlarm(Date.now() + 20 * 3_600_000));
    await join(s.friend, s.g, s.voice);
    await settle();
    const at = await inDo(s.g, (i) => i.ctx.storage.getAlarm());
    expect(at - Date.now()).toBeLessThan(6 * 60_000);
    f.ws.close();
  });
});

describe("moderation", () => {
  it("checks each permission bit, rank, and the move rules", async () => {
    const s = await setup();
    const socks = [await connect(s.owner, s.g), await connect(s.friend, s.g), await connect(s.third, s.g)];
    await join(s.friend, s.g, s.voice);
    const url = `${base(s.g)}/voice/members/${s.friend.userId}`;
    expect((await api(s.third, "PATCH", url, { srvMuted: true })).status).toBe(403);
    await roleFor(s.owner, s.g, s.third, "Muter", P.view | P.connect | P.speak | P.muteOthers);
    expect((await api(s.third, "PATCH", url, { srvMuted: true })).body.participant.srvMuted).toBe(true);
    expect((await api(s.third, "PATCH", url, { srvDeafened: true })).status).toBe(403); // needs deafenOthers
    expect((await api(s.owner, "PATCH", url, { srvDeafened: true })).body.participant.srvDeafened).toBe(true);
    expect(
      (await api(s.third, "PATCH", `${base(s.g)}/voice/members/${s.owner.userId}`, { srvMuted: true })).status,
    ).toBe(404); // owner not in voice
    expect((await api(s.owner, "PATCH", url, {})).status).toBe(400);
    expect((await api(s.owner, "PATCH", url, { srvMuted: true, moveTo: s.voice })).status).toBe(400);
    // the muted publisher can no longer be pulled, the deafened person cannot pull
    const lounge2 = await addVoice(s.owner, s.g, "Second");
    expect((await api(s.owner, "PATCH", url, { moveTo: s.g.channelId })).status).toBe(400); // text channel
    const moved = await api(s.owner, "PATCH", url, { moveTo: lounge2 });
    expect(moved.status).toBe(200);
    await settle();
    expect(socks[1].events.some((e) => e.type === "voice-moved" && e.channelId === lounge2)).toBe(true);
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice").one().n)).toBe(0);
    socks.forEach((x) => x.ws.close());
  });

  it("outsiders cannot moderate", async () => {
    const s = await setup();
    expect(
      (await api(s.stranger, "PATCH", `${base(s.g)}/voice/members/${s.friend.userId}`, { srvMuted: true })).status,
    ).toBe(404);
  });
});

describe("tracks proxy", () => {
  async function two(s: Setup) {
    const f = await connect(s.friend, s.g);
    const t = await connect(s.third, s.g);
    const a = (await join(s.friend, s.g, s.voice)).body;
    const b = (await join(s.third, s.g, s.voice)).body;
    return { f, t, a, b };
  }
  const post = (m: Member, g: TestGuild, who: any, channelId: string, op: string, body: any) =>
    api(m, "POST", `${base(g)}/voice/tracks`, { op, channelId, sessionId: who.sessionId, token: who.token, body });
  const offer = { type: "offer", sdp: "v=0 offer" };

  it("pushes, pulls in one call, renegotiates and closes with the right SFU methods", async () => {
    const s = await setup();
    const { f, t, a, b } = await two(s);
    const push = await post(s.friend, s.g, a, s.voice, "new", {
      sessionDescription: offer,
      tracks: [{ location: "local", mid: "0", trackName: "audio", extra: "dropped" }],
    });
    expect(push.status).toBe(200);
    expect(push.body.sessionDescription.type).toBe("answer");
    const pull = await post(s.third, s.g, b, s.voice, "new", {
      tracks: [{ location: "remote", sessionId: a.sessionId, trackName: "audio" }],
      autoDiscover: true,
    });
    expect(pull.status).toBe(200);
    await post(s.third, s.g, b, s.voice, "renegotiate", { sessionDescription: { type: "answer", sdp: "v=0 a" } });
    await post(s.third, s.g, b, s.voice, "close", { tracks: [{ mid: "1" }], sessionDescription: offer });
    const calls = sfu
      .filter((c) => !c.url.endsWith("/sessions/new"))
      .map((c) => `${c.method} ${c.url.split("/sessions/")[1]}`);
    expect(calls).toEqual([
      `POST ${a.sessionId}/tracks/new`,
      `POST ${b.sessionId}/tracks/new`,
      `PUT ${b.sessionId}/renegotiate`,
      `PUT ${b.sessionId}/tracks/close`,
    ]);
    expect(sfu.find((c) => c.url.endsWith(`${a.sessionId}/tracks/new`))!.body.tracks[0]).toEqual({
      location: "local",
      mid: "0",
      trackName: "audio",
    });
    expect(JSON.stringify(sfu)).not.toContain("autoDiscover");
    f.ws.close();
    t.ws.close();
  });

  it("refuses bad tokens, other channels' sessions, own session, oversize bodies and unknown ops", async () => {
    const s = await setup();
    const { f, t, a, b } = await two(s);
    const other = await addVoice(s.owner, s.g, "Other");
    const o = await connect(s.owner, s.g);
    const c = (await join(s.owner, s.g, other)).body;
    const pull = (sess: string) => ({ tracks: [{ location: "remote", sessionId: sess, trackName: "audio" }] });
    expect((await post(s.friend, s.g, { ...a, token: "1.abc" }, s.voice, "new", pull(b.sessionId))).status).toBe(403);
    expect((await post(s.third, s.g, a, s.voice, "new", pull(b.sessionId))).status).toBe(403); // someone else's token
    expect((await post(s.friend, s.g, a, other, "new", pull(c.sessionId))).status).toBe(403); // token bound to channel
    expect((await post(s.friend, s.g, a, s.voice, "new", pull(c.sessionId))).status).toBe(403); // other channel's session
    expect((await post(s.friend, s.g, a, s.voice, "new", pull(a.sessionId))).status).toBe(400); // own
    expect((await post(s.friend, s.g, a, s.voice, "new", pull("nosuchsession1"))).status).toBe(403);
    expect((await post(s.friend, s.g, a, s.voice, "bogus", {})).status).toBe(400);
    expect(
      (await post(s.friend, s.g, a, s.voice, "renegotiate", { sessionDescription: { type: "offer", sdp: "x" } }))
        .status,
    ).toBe(400);
    const big = await api(s.friend, "POST", `${base(s.g)}/voice/tracks`, {
      op: "renegotiate",
      channelId: s.voice,
      sessionId: a.sessionId,
      token: a.token,
      body: { sessionDescription: { type: "answer", sdp: "x".repeat(70_000) } },
    });
    expect(big.status).toBe(413);
    expect(sfu.filter((x) => x.url.includes("/tracks/") || x.url.includes("renegotiate"))).toHaveLength(0);
    [f, t, o].forEach((x) => x.ws.close());
  });

  it("refuses pulls for deafened listeners and from muted speakers; leaving invalidates pulls", async () => {
    const s = await setup();
    const { f, t, a, b } = await two(s);
    const pull = (sess: string) => ({ tracks: [{ location: "remote", sessionId: sess, trackName: "audio" }] });
    await api(s.owner, "PATCH", `${base(s.g)}/voice/members/${s.third.userId}`, { srvMuted: true });
    expect((await post(s.friend, s.g, a, s.voice, "new", pull(b.sessionId))).status).toBe(403);
    await api(s.owner, "PATCH", `${base(s.g)}/voice/members/${s.friend.userId}`, { srvDeafened: true });
    expect((await post(s.friend, s.g, a, s.voice, "new", pull(b.sessionId))).status).toBe(403);
    await api(s.third, "POST", `${base(s.g)}/voice/leave`, {});
    await api(s.owner, "PATCH", `${base(s.g)}/voice/members/${s.friend.userId}`, { srvDeafened: false });
    expect((await post(s.friend, s.g, a, s.voice, "new", pull(b.sessionId))).status).toBe(403);
    f.ws.close();
    t.ws.close();
  });
});

describe("egress metering and the budget", () => {
  it("accrues N(N-1) x rate x dt per interval and flushes voice_kb", async () => {
    const s = await setup();
    const f = await connect(s.friend, s.g);
    const t = await connect(s.third, s.g);
    await join(s.friend, s.g, s.voice);
    await join(s.third, s.g, s.voice);
    await inDo(s.g, (i) => i.sql.exec("UPDATE voice_acc SET at = ?1", Date.now() - 60_000));
    await runDurableObjectAlarm(doStub(s.g));
    await settle();
    const row = await db.prepare("SELECT voice_kb AS kb FROM usage_daily").first<{ kb: number }>();
    // 2 people: 2 x 1 x 60 s x 10.5 kB/s = 1260 kB (plus a few ms of rounding)
    expect(row!.kb).toBeGreaterThanOrEqual(1255);
    expect(row!.kb).toBeLessThan(1300);
    f.ws.close();
    t.ws.close();
  });

  it("the last person leaving still pays for the whole call (head-count per interval)", async () => {
    const s = await setup();
    const f = await connect(s.friend, s.g);
    const t = await connect(s.third, s.g);
    await join(s.friend, s.g, s.voice);
    await join(s.third, s.g, s.voice);
    await inDo(s.g, (i) => i.sql.exec("UPDATE voice_acc SET at = ?1", Date.now() - 100_000));
    await api(s.friend, "POST", `${base(s.g)}/voice/leave`, {});
    await api(s.third, "POST", `${base(s.g)}/voice/leave`, {});
    await settle();
    const row = await db.prepare("SELECT voice_kb AS kb FROM usage_daily").first<{ kb: number }>();
    expect(row!.kb).toBeGreaterThanOrEqual(2090);
    f.ws.close();
    t.ws.close();
  });

  it("refuses joins at the day cap and the 30-day cap, and ends calls on the tick", async () => {
    const s = await setup();
    const f = await connect(s.friend, s.g);
    await join(s.friend, s.g, s.voice);
    const today = new Date().toISOString().slice(0, 10);
    await db.prepare("INSERT INTO usage_daily (day, voice_kb) VALUES (?1, 25000000)").bind(today).run();
    expect((await join(s.third, s.g, s.voice)).status).toBe(429);
    await runDurableObjectAlarm(doStub(s.g));
    expect(await inDo(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM voice").one().n)).toBe(0);
    expect(f.events.some((e) => e.type === "voice-ended" && e.reason === "limit")).toBe(true);
    await db.prepare("DELETE FROM usage_daily").run();
    const old = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
    await db.prepare("INSERT INTO usage_daily (day, voice_kb) VALUES (?1, 850000000)").bind(old).run();
    resetUsageCache(); // the sum of earlier days is kept for an hour in production
    const t = await connect(s.third, s.g);
    expect((await join(s.third, s.g, s.voice)).status).toBe(429);
    f.ws.close();
    t.ws.close();
  });
});

describe("security review fixes", () => {
  const pull = (sess: string) => ({ tracks: [{ location: "remote", sessionId: sess, trackName: "audio" }] });

  it("a malformed token is a 403, not a server error", async () => {
    const s = await setup();
    const f = await connect(s.friend, s.g);
    const a = (await join(s.friend, s.g, s.voice)).body;
    for (const t of ["9999999999999.!!!", "9999999999999.", "nodot", "9999999999999.a=b"]) {
      const r = await api(s.friend, "POST", `${base(s.g)}/voice/tracks`, {
        op: "close",
        channelId: s.voice,
        sessionId: a.sessionId,
        token: t,
        body: {},
      });
      expect(r.status).toBe(403);
    }
    f.ws.close();
  });

  it("server mute and deafen survive leave and rejoin; nobody can lift their own", async () => {
    const s = await setup();
    const socks = [await connect(s.owner, s.g), await connect(s.friend, s.g)];
    await join(s.friend, s.g, s.voice);
    const url = `${base(s.g)}/voice/members/${s.friend.userId}`;
    await api(s.owner, "PATCH", url, { srvMuted: true, srvDeafened: undefined });
    await api(s.owner, "PATCH", url, { srvDeafened: true });
    await api(s.friend, "POST", `${base(s.g)}/voice/leave`, {});
    const again = await join(s.friend, s.g, s.voice);
    expect(again.body.state).toMatchObject({ srvMuted: true, srvDeafened: true });
    // a muter muted by a higher rank cannot clear it on themselves
    await roleFor(s.owner, s.g, s.friend, "Muter", P.view | P.connect | P.speak | P.muteOthers | P.deafenOthers);
    expect((await api(s.friend, "PATCH", url, { srvMuted: false })).status).toBe(403);
    expect((await api(s.owner, "PATCH", url, { srvMuted: false })).status).toBe(200);
    await api(s.owner, "PATCH", url, { srvDeafened: false });
    await api(s.friend, "POST", `${base(s.g)}/voice/leave`, {});
    expect((await join(s.friend, s.g, s.voice)).body.state).toMatchObject({ srvMuted: false, srvDeafened: false });
    socks.forEach((x) => x.ws.close());
  });

  it("prunes expired server-mute keeps when someone leaves (nothing else runs on an empty channel)", async () => {
    const s = await setup();
    const sock = await connect(s.friend, s.g);
    await inDo(s.g, (i) =>
      i.sql.exec("INSERT INTO voice_mod (user_id, srv_muted, srv_deafened, until) VALUES ('old', 1, 0, ?1)", 1),
    );
    await join(s.friend, s.g, s.voice);
    await api(s.friend, "POST", `${base(s.g)}/voice/leave`, {});
    const left = await inDo(s.g, (i) => i.sql.exec("SELECT user_id FROM voice_mod WHERE user_id = 'old'").toArray());
    expect(left).toHaveLength(0);
    sock.ws.close();
  });

  it("refuses a second active pull of the same track but allows unlimited watch/unwatch cycles", async () => {
    const s = await setup();
    const f = await connect(s.friend, s.g);
    const t = await connect(s.third, s.g);
    const a = (await join(s.friend, s.g, s.voice)).body;
    const b = (await join(s.third, s.g, s.voice)).body;
    const post = (op: string, body: any) =>
      api(s.friend, "POST", `${base(s.g)}/voice/tracks`, {
        op,
        channelId: s.voice,
        sessionId: a.sessionId,
        token: a.token,
        body,
      });
    const first = await post("new", pull(b.sessionId));
    expect(first.status).toBe(200);
    const again = await post("new", pull(b.sessionId));
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("already_pulled");
    // unwatch (close by mid) and watch again, ten times: never a 429 (close is not limited by the pull limiter)
    let mid = first.body.tracks[0].mid;
    for (let n = 0; n < 10; n++) {
      expect((await post("close", { tracks: [{ mid }] })).status).toBe(200);
      const r = await post("new", pull(b.sessionId));
      expect(r.status).toBe(200);
      mid = r.body.tracks[0].mid;
    }
    f.ws.close();
    t.ws.close();
  });
});
