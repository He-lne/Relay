import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PUSH_FANOUT_CAP, type PushPayload } from "../../shared/push";
import { setPushSender, type Sender } from "../guild-push";
import { api, db } from "./helpers";
import {
  addToGuild,
  keyOf,
  makeGuild,
  openSocket,
  registerMember,
  say,
  type Member,
  type TestGuild,
} from "./guild-helpers";
import { allowPlain, callHook, makeHook, setup as botSetup } from "./bots-helpers";
import { inGuild } from "./guild-mod-helpers";
import { encryptMessage } from "../../shared/crypto/channelKeys";
import { insertDevice, makeDevice, type Device } from "./push-helpers";

interface Call {
  endpoints: string[];
  payload: PushPayload;
  opts: { topic?: string; urgency?: string };
}
let calls: Call[] = [];
const fake: Sender = async (_env, targets, payload, opts) => {
  calls.push({ endpoints: targets.map((t) => t.endpoint), payload, opts });
  return { sent: targets.length, dropped: 0, dead: 0, failed: 0 };
};
beforeEach(() => {
  calls = [];
  setPushSender(fake);
});
afterEach(() => setPushSender());

const settle = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const uname = () => "gp" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
const base = (g: TestGuild) => `/api/guilds/${g.guildId}`;

/** A member with one device; joined straight into the Guild (no key sealing: push never needs it). */
async function withDevice(m: Member) {
  const d = await makeDevice();
  await insertDevice(m.userId, d);
  return d;
}
async function sayMentioning(m: Member, g: TestGuild, users: string[], everyone = false) {
  const epoch = 1;
  const clientId = crypto.randomUUID();
  const body = await encryptMessage(keyOf(g, g.channelId, epoch), "hey", {
    guildId: g.guildId,
    channelId: g.channelId,
    epoch,
    authorId: m.userId,
    kind: "text",
    clientId,
  });
  return api(m, "POST", `${base(g)}/channels/${g.channelId}/messages`, {
    body,
    epoch,
    clientId,
    mentions: { users, roles: [], everyone },
  });
}
const setPrefs = (m: Member, g: TestGuild, prefs: unknown) => api(m, "PUT", `${base(g)}/push-prefs`, prefs);

async function small() {
  const owner = await registerMember(uname());
  const bob = await registerMember(uname());
  const carol = await registerMember(uname());
  const g = await makeGuild(owner);
  for (const m of [bob, carol]) await addToGuild(owner, m, g);
  const devs: Record<string, Device> = { [bob.userId]: await withDevice(bob), [carol.userId]: await withDevice(carol) };
  return { owner, bob, carol, g, devs };
}

describe("push prefs routes (B5)", () => {
  it("GET gives defaults, PUT stores and overwrites, GET returns it", async () => {
    const { bob, g } = await small();
    const d = await api(bob, "GET", `${base(g)}/push-prefs`);
    expect(d.body.prefs).toMatchObject({ level: "all", saved: false });
    const put = await setPrefs(bob, g, { level: "mentions", channels: [{ channelId: g.channelId, level: "nothing" }] });
    expect(put.status).toBe(200);
    expect((await setPrefs(bob, g, { level: "nothing", dndUntil: 5 })).status).toBe(200);
    const got = await api(bob, "GET", `${base(g)}/push-prefs`);
    expect(got.body.prefs).toMatchObject({ level: "nothing", dndUntil: 5, channels: [], saved: true });
  });

  it("non-member 404; unknown field and oversize 400", async () => {
    const { bob, g } = await small();
    const stranger = await registerMember(uname());
    expect((await api(stranger, "GET", `${base(g)}/push-prefs`)).status).toBe(404);
    expect((await setPrefs(stranger, g, { level: "all" })).status).toBe(404);
    expect((await setPrefs(bob, g, { level: "all", extra: 1 })).status).toBe(400);
    expect((await setPrefs(bob, g, { level: "loud" })).status).toBe(400);
    expect((await setPrefs(bob, g, { level: "all", pad: "x".repeat(5000) })).status).toBe(413);
  });

  it("is removed when the person leaves", async () => {
    const { bob, g } = await small();
    await setPrefs(bob, g, { level: "mentions" });
    expect((await api(bob, "POST", `${base(g)}/leave`)).status).toBe(200);
    const rows = await inGuild(g, (i) =>
      i.sql.exec("SELECT 1 FROM push_prefs WHERE user_id = ?1", bob.userId).toArray(),
    );
    expect(rows).toHaveLength(0);
  });
});

describe("guild push dispatch (B6)", () => {
  it("pushes members with devices, not the author, with ids only", async () => {
    const { owner, bob, carol, g, devs } = await small();
    await say(owner, g, "secret text");
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].endpoints.sort()).toEqual([devs[bob.userId].endpoint, devs[carol.userId].endpoint].sort());
    expect(calls[0].payload).toEqual({ v: 1, k: "m", g: g.guildId, c: g.channelId, n: 1 });
    expect(JSON.stringify(calls)).not.toContain("secret text");
    expect(calls[0].opts.topic).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("mention sends with the flag and high urgency; plain recipients get a normal push", async () => {
    const { owner, bob, carol, g, devs } = await small();
    await sayMentioning(owner, g, [bob.userId]);
    await settle();
    const m = calls.find((c) => c.payload.k === "mention")!;
    expect(m.endpoints).toEqual([devs[bob.userId].endpoint]);
    expect(m.opts.urgency).toBe("high");
    const p = calls.find((c) => c.payload.k === "m")!;
    expect(p.endpoints).toEqual([devs[carol.userId].endpoint]);
  });

  it("@everyone is a mention for everyone except people who suppressed it (server-side)", async () => {
    const { owner, bob, carol, g, devs } = await small();
    expect((await setPrefs(bob, g, { level: "mentions", suppressEveryone: true })).status).toBe(200);
    expect((await setPrefs(carol, g, { level: "mentions" })).status).toBe(200);
    await sayMentioning(owner, g, [], true);
    await settle();
    const m = calls.filter((c) => c.payload.k === "mention").flatMap((c) => c.endpoints);
    expect(m).toEqual([devs[carol.userId].endpoint]);
    expect(calls.flatMap((c) => c.endpoints)).not.toContain(devs[bob.userId].endpoint);
  });

  it("honours level nothing, mentions-only, mute, dnd and channel overrides", async () => {
    const { owner, bob, carol, g } = await small();
    const dave = await registerMember(uname());
    await addToGuild(owner, dave, g);
    const erin = await registerMember(uname());
    await addToGuild(owner, erin, g);
    await withDevice(dave);
    await withDevice(erin);
    await setPrefs(bob, g, { level: "nothing" });
    await setPrefs(carol, g, { level: "mentions" });
    await setPrefs(dave, g, { level: "all", dndUntil: Date.now() + 3_600_000 });
    await setPrefs(erin, g, { level: "all", channels: [{ channelId: g.channelId, level: "nothing" }] });
    await say(owner, g, "x");
    await settle();
    expect(calls).toHaveLength(0);
    // a mention gets through level mentions, but not nothing, dnd, or a channel override of nothing
    await sayMentioning(owner, g, [bob.userId, carol.userId, dave.userId, erin.userId]);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].payload.k).toBe("mention");
    expect(calls[0].endpoints).toHaveLength(1);
  });

  it("a muted server still delivers mentions", async () => {
    const { owner, bob, g, devs } = await small();
    await setPrefs(bob, g, { level: "all", mutedUntil: Date.now() + 3_600_000 });
    await say(owner, g, "x");
    await settle();
    expect(calls.flatMap((c) => c.endpoints)).not.toContain(devs[bob.userId].endpoint);
    await sayMentioning(owner, g, [bob.userId]);
    await settle();
    expect(calls.flatMap((c) => c.endpoints)).toContain(devs[bob.userId].endpoint);
  });

  it("skips a member with a live socket", async () => {
    const { owner, bob, carol, g, devs } = await small();
    const ws = (await openSocket(bob, g.guildId)).webSocket!;
    ws.accept();
    await say(owner, g, "x");
    await settle();
    ws.close();
    expect(calls.flatMap((c) => c.endpoints)).toEqual([devs[carol.userId].endpoint]);
  });

  it("a burst of 20 messages makes one push per recipient (30 s window)", async () => {
    const { owner, g } = await small();
    for (let i = 0; i < 20; i++) await say(owner, g, "m" + i);
    await settle(300);
    expect(calls.flatMap((c) => c.endpoints)).toHaveLength(2);
  });

  it("a mention breaks through the window of an earlier plain push", async () => {
    const { owner, bob, g } = await small();
    await say(owner, g, "one");
    await settle();
    await sayMentioning(owner, g, [bob.userId]);
    await settle();
    expect(calls.filter((c) => c.payload.k === "mention")).toHaveLength(1);
  });

  it("webhook (plaintext) posts never push", async () => {
    const { owner, boss, bob, carol, g } = await botSetup();
    for (const m of [bob, carol]) await withDevice(m);
    await allowPlain(boss, g);
    const h = await makeHook(boss, g);
    expect((await callHook(h.path, { content: "deploy done" })).status).toBe(201);
    await settle();
    expect(calls).toHaveLength(0);
    void owner;
  });

  it("over 25 members: mentions-only by default; with prefs 'all', 40 members -> at most 25 sends, mentioned first", async () => {
    const owner = await registerMember(uname());
    const g = await makeGuild(owner);
    const people: Member[] = [];
    for (let i = 0; i < 39; i++) people.push(await registerMember(uname()));
    const devs = new Map<string, Device>();
    for (const m of people) devs.set(m.userId, await withDevice(m));
    await inGuild(g, (i) => {
      for (const m of people) {
        i.sql.exec("INSERT INTO members (user_id, joined_at) VALUES (?1, ?2)", m.userId, Date.now());
      }
    });
    await say(owner, g, "hello all");
    await settle();
    expect(calls).toHaveLength(0); // default for big servers: mentions only
    const late = [people[37], people[38]];
    await sayMentioning(
      owner,
      g,
      late.map((m) => m.userId),
    );
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].endpoints.sort()).toEqual(late.map((m) => devs.get(m.userId)!.endpoint).sort());
    // everybody opts in to all messages
    calls = [];
    await inGuild(g, (i) => {
      for (const m of people)
        i.sql.exec(
          "INSERT INTO push_prefs (user_id, prefs) VALUES (?1, ?2)",
          m.userId,
          JSON.stringify({ level: "all", mutedUntil: 0, dndUntil: 0, channels: [] }),
        );
      i.push.last.clear();
    });
    await sayMentioning(owner, g, [people[30].userId]);
    await settle();
    const total = calls.flatMap((c) => c.endpoints);
    expect(total.length).toBeLessThanOrEqual(PUSH_FANOUT_CAP);
    expect(total.length).toBe(PUSH_FANOUT_CAP);
    expect(calls[0].payload.k).toBe("mention");
    expect(calls[0].endpoints).toEqual([devs.get(people[30].userId)!.endpoint]);
  });

  it("members without a device never take a slot from members who have one", async () => {
    const owner = await registerMember(uname());
    const g = await makeGuild(owner);
    const ghosts: Member[] = [];
    for (let i = 0; i < 70; i++) ghosts.push(await registerMember(uname()));
    const real = await registerMember(uname());
    const dev = await withDevice(real);
    await inGuild(g, (i) => {
      for (const m of [...ghosts, real]) {
        i.sql.exec("INSERT INTO members (user_id, joined_at) VALUES (?1, ?2)", m.userId, Date.now());
        i.sql.exec(
          "INSERT INTO push_prefs (user_id, prefs) VALUES (?1, ?2)",
          m.userId,
          JSON.stringify({ level: "all", mutedUntil: 0, dndUntil: 0, channels: [] }),
        );
      }
    });
    await say(owner, g, "anyone?");
    await settle();
    expect(calls.flatMap((c) => c.endpoints)).toEqual([dev.endpoint]);
  });

  it("a mention uses its own push topic, so a plain push cannot replace it", async () => {
    const { owner, bob, g } = await small();
    await sayMentioning(owner, g, [bob.userId]);
    await settle();
    await say(owner, g, "plain");
    await settle();
    const m = calls.find((c) => c.payload.k === "mention")!;
    const plain = calls.find((c) => c.payload.k === "m")!;
    expect(m.opts.topic).toBeTruthy();
    expect(plain.opts.topic).toBeTruthy();
    expect(m.opts.topic).not.toBe(plain.opts.topic);
  });

  it("over the site-wide daily cap: mentions only", async () => {
    await db
      .prepare(
        "INSERT INTO usage_daily (day, push_sent) VALUES (?1, 3000) ON CONFLICT(day) DO UPDATE SET push_sent = 3000",
      )
      .bind(new Date().toISOString().slice(0, 10))
      .run();
    const { owner, bob, g, devs } = await small();
    await say(owner, g, "x");
    await settle();
    expect(calls).toHaveLength(0);
    await sayMentioning(owner, g, [bob.userId]);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].endpoints).toEqual([devs[bob.userId].endpoint]);
    await db.prepare("UPDATE usage_daily SET push_sent = 0").run();
  });
});
