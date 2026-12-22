import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { readSiteSettings } from "../features";
import { P } from "../../shared/permissions";
import { api } from "./helpers";
import { sayWith } from "./guild-mod-helpers";
import {
  allowPlain,
  base,
  botCall,
  connectBot,
  connectMember,
  db,
  inGuild,
  makeBot,
  reset,
  settle,
  setup,
  waitFor,
} from "./bots-helpers";

beforeEach(async () => {
  await reset();
  await db.prepare("DELETE FROM site_settings WHERE key = 'bots'").run();
});

const ROLL = [
  {
    name: "roll",
    description: "Roll a die",
    options: [
      { name: "sides", description: "faces", type: "int", required: true },
      { name: "note", description: "text", type: "string" },
    ],
  },
  { name: "ping", description: "Say pong", options: [] },
];
const messages = async (m: any, g: any) =>
  (await api(m, "GET", `${base(g)}/channels/${g.channelId}/messages`)).body.messages as any[];
const structure = async (m: any, g: any) => (await api(m, "GET", `${base(g)}/structure`)).body.structure;

/** A guild with a bot that has registered ROLL, connected, plus a member socket for the invoker. */
async function live() {
  const s = await setup();
  const bot = await makeBot(s.boss, s.g);
  expect((await botCall(bot.token, "PUT", "/api/bots/commands", { commands: ROLL })).status).toBe(200);
  const gw = await connectBot(bot.token);
  expect(gw.status).toBe(101);
  const me = await connectMember(s.bob, s.g);
  const bobFrames = me.frames;
  const roll = (options: unknown = { sides: 6 }, over: Record<string, unknown> = {}) =>
    me.ws.send(
      JSON.stringify({ type: "interact", botId: bot.id, channelId: s.g.channelId, command: "roll", options, ...over }),
    );
  return { ...s, bot, gw, me, bobFrames, roll };
}

describe("bots", () => {
  it("need manageWebhooks, cap at 3, validate scopes; the token is shown once and only its hash is kept", async () => {
    const { owner, boss, bob, g } = await setup();
    expect((await api(bob, "POST", `${base(g)}/bots`, { name: "x", scopes: ["commands"] })).status).toBe(403);
    expect((await api(boss, "POST", `${base(g)}/bots`, { name: "x", scopes: [] })).status).toBe(400);
    expect((await api(boss, "POST", `${base(g)}/bots`, { name: "x", scopes: ["admin"] })).status).toBe(400);
    expect((await api(boss, "POST", `${base(g)}/bots`, { name: "x", scopes: ["post", "post"] })).status).toBe(400);
    const b = await makeBot(boss, g);
    expect(b.token).toMatch(new RegExp(`^Bot ${g.guildId}\\.${b.id}\\.[\\w-]{43}\\.[\\w-]{43}$`));
    const secret = b.token.split(".")[2];
    const stored = await inGuild(g, (i) => i.sql.exec("SELECT * FROM bots").toArray());
    expect(JSON.stringify(stored)).not.toContain(secret);
    await makeBot(boss, g, "two");
    await makeBot(boss, g, "three");
    expect((await api(boss, "POST", `${base(g)}/bots`, { name: "four", scopes: ["post"] })).status).toBe(400);
    const list = (await api(owner, "GET", `${base(g)}/bots`)).body.bots;
    expect(list).toHaveLength(3);
    expect(JSON.stringify(list)).not.toContain(secret);
  });

  it("audits create, rotate and delete (no tokens)", async () => {
    const { owner, boss, g } = await setup();
    const b = await makeBot(boss, g);
    await api(boss, "POST", `${base(g)}/bots/${b.id}/rotate`);
    await api(boss, "DELETE", `${base(g)}/bots/${b.id}`);
    const rows = (await api(owner, "GET", `${base(g)}/audit`)).body.entries as any[];
    for (const a of ["bot.create", "bot.rotate", "bot.delete"]) expect(rows.map((r) => r.action)).toContain(a);
    expect(JSON.stringify(rows)).not.toContain(b.token.split(".")[2]);
  });

  it("rotate kills the old token and its socket; delete removes commands from the structure", async () => {
    const { boss, bob, g } = await setup();
    const b = await makeBot(boss, g);
    await botCall(b.token, "PUT", "/api/bots/commands", { commands: ROLL });
    expect((await structure(bob, g)).bots[0].commands).toHaveLength(2);
    const gw = await connectBot(b.token);
    const rot = await api(boss, "POST", `${base(g)}/bots/${b.id}/rotate`);
    expect(await waitFor(() => gw.closed() !== null)).toBe(true);
    expect((await botCall(b.token, "PUT", "/api/bots/commands", { commands: [] })).status).toBe(401);
    expect((await botCall(rot.body.token, "PUT", "/api/bots/commands", { commands: ROLL })).status).toBe(200);
    await api(boss, "DELETE", `${base(g)}/bots/${b.id}`);
    expect((await structure(bob, g)).bots).toBeUndefined();
    expect((await botCall(rot.body.token, "PUT", "/api/bots/commands", { commands: [] })).status).toBe(401);
  });
});

describe("registering commands", () => {
  it("replaces the list in one write batch, and a bad list changes nothing", async () => {
    const { boss, bob, g } = await setup();
    const b = await makeBot(boss, g);
    expect((await botCall(b.token, "PUT", "/api/bots/commands", { commands: ROLL })).body.count).toBe(2);
    const bad = await botCall(b.token, "PUT", "/api/bots/commands", {
      commands: [ROLL[0], { name: "BAD NAME", description: "", options: [] }],
    });
    expect(bad.status).toBe(400);
    expect((await structure(bob, g)).bots[0].commands.map((c: any) => c.name)).toEqual(["ping", "roll"]);
    // a changed list is limited to one rewrite a minute per bot (see hardening tests); move the clock back
    await inGuild(g, (i) => i.sql.exec("DELETE FROM meta WHERE k LIKE 'cmdput:%'"));
    await botCall(b.token, "PUT", "/api/bots/commands", { commands: [ROLL[1]] });
    expect((await structure(bob, g)).bots[0].commands.map((c: any) => c.name)).toEqual(["ping"]);
  });

  it("caps 25 commands, 5 options, validates names, descriptions, option types; no token or hash in the structure", async () => {
    const { boss, bob, g } = await setup();
    const b = await makeBot(boss, g);
    const put = (commands: unknown) => botCall(b.token, "PUT", "/api/bots/commands", { commands });
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: "c" + i, description: "", options: [] }));
    expect((await put(many(26))).status).toBe(400);
    expect((await put(many(25))).status).toBe(200);
    expect((await put([{ name: "a", description: "x".repeat(101), options: [] }])).status).toBe(400);
    expect(
      (
        await put([
          {
            name: "a",
            description: "",
            options: Array.from({ length: 6 }, (_, i) => ({ name: "o" + i, description: "", type: "string" })),
          },
        ])
      ).status,
    ).toBe(400);
    expect(
      (await put([{ name: "a", description: "", options: [{ name: "o", description: "", type: "user" }] }])).status,
    ).toBe(400);
    expect((await put([{ name: "a", description: "", extra: 1, options: [] }])).status).toBe(400);
    const text = JSON.stringify((await structure(bob, g)).bots);
    expect(text).not.toMatch(/token|hash/i);
  });

  it("needs the commands scope", async () => {
    const { boss, g } = await setup();
    const b = await makeBot(boss, g, "poster", ["post"]);
    expect((await botCall(b.token, "PUT", "/api/bots/commands", { commands: [] })).status).toBe(403);
    expect((await connectBot(b.token)).status).toBe(403);
  });
});

describe("the gateway", () => {
  it("refuses bad tokens, browsers (Origin) and plain GETs; one socket per bot", async () => {
    const { boss, g } = await setup();
    const b = await makeBot(boss, g);
    expect((await connectBot("Bot nonsense")).status).toBe(401);
    expect((await connectBot(b.token, { Origin: "https://relay.test" })).status).toBe(403);
    expect((await botCall(b.token, "GET", "/api/bots/gateway")).status).toBe(426);
    const first = await connectBot(b.token);
    expect(first.status).toBe(101);
    const second = await connectBot(b.token);
    expect(second.status).toBe(101);
    expect(await waitFor(() => first.closed() !== null)).toBe(true);
    expect(second.closed()).toBeNull();
    second.ws!.close();
  });

  it("answers ping without waking the object, never sets an alarm, and closes on any other frame", async () => {
    const { boss, g } = await setup();
    const b = await makeBot(boss, g);
    const gw = await connectBot(b.token);
    gw.ws!.send("ping");
    expect(await waitFor(() => gw.frames.includes("pong"))).toBe(true);
    expect(await inGuild(g, (i) => i.ctx.storage.getAlarm())).toBeNull();
    gw.ws!.send(JSON.stringify({ type: "hello" }));
    expect(await waitFor(() => gw.closed() !== null)).toBe(true);
  });

  it("never receives messages, members, keys or structure frames: only interactions", async () => {
    const { owner, boss, bob, carol, g } = await setup();
    const b = await makeBot(boss, g);
    const gw = await connectBot(b.token);
    await sayWith(bob, g, "secret chatter");
    await api(owner, "POST", `${base(g)}/roles`, { name: "R", perms: P.view });
    await api(owner, "POST", `${base(g)}/categories`, { name: "cat" });
    await api(owner, "PATCH", `${base(g)}/members/${carol.userId}/nickname`, { nickname: "caz" });
    await api(owner, "DELETE", `${base(g)}/members/${carol.userId}`);
    await settle(150);
    expect(gw.frames).toEqual([]);
  });
});

describe("slash commands", () => {
  it("forwards an invocation to the bot with only the command, options, channel and who ran it", async () => {
    const { bob, bot, g, gw, me, roll } = await live();
    roll({ sides: 20, note: "go" });
    expect(await waitFor(() => gw.frames.length > 0)).toBe(true);
    const f = gw.frames[0];
    expect(f).toMatchObject({
      type: "interaction",
      command: "roll",
      options: { sides: 20, note: "go" },
      channelId: g.channelId,
      userId: bob.userId,
      username: bob.username,
    });
    expect(Object.keys(f).sort()).toEqual(["channelId", "command", "id", "options", "type", "userId", "username"]);
    expect(await waitFor(() => me.frames.some((x) => x.type === "interaction-sent"))).toBe(true);
    expect(await inGuild(g, (i) => i.ctx.storage.getAlarm())).toBeNull();
    expect(bot.id).toBeTruthy();
  });

  it("answers at once when the bot is offline, and stores nothing", async () => {
    const s = await setup();
    const bot = await makeBot(s.boss, s.g);
    await botCall(bot.token, "PUT", "/api/bots/commands", { commands: ROLL });
    const me = await connectMember(s.bob, s.g);
    const before = await inGuild(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM messages").one().n);
    me.ws.send(
      JSON.stringify({ type: "interact", botId: bot.id, channelId: s.g.channelId, command: "ping", options: {} }),
    );
    expect(await waitFor(() => me.frames.some((f) => f.type === "interaction-error" && f.code === "bot_offline"))).toBe(
      true,
    );
    expect(await inGuild(s.g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM messages").one().n)).toBe(before);
    expect(await inGuild(s.g, (i) => i.botState.interactions.size)).toBe(0);
  });

  it("checks useCommands, the channel and send; unknown commands and bad options are refused", async () => {
    const { bot, g, gw, me, bobFrames, roll } = await live();
    roll({ sides: "six" });
    roll({});
    roll({ sides: 3, extra: 1 });
    roll({ sides: 3 }, { command: "nope" });
    roll({ sides: 3 }, { channelId: crypto.randomUUID() });
    me.ws.send("{broken");
    await settle(150);
    expect(gw.frames).toEqual([]);
    const codes = bobFrames.filter((f) => f.type === "interaction-error").map((f) => f.code);
    expect(codes.filter((c) => c === "invalid")).toHaveLength(3);
    expect(codes).toContain("unknown");
    expect(codes).toContain("forbidden");
    // taking useCommands away from @everyone
    await inGuild(g, (i) => i.sql.exec("UPDATE roles SET perms = perms & ~?1 WHERE id = 'everyone'", P.useCommands));
    bobFrames.length = 0;
    roll({ sides: 4 });
    expect(await waitFor(() => bobFrames.some((f) => f.type === "interaction-error" && f.code === "forbidden"))).toBe(
      true,
    );
    expect(gw.frames).toEqual([]);
    void bot;
  });

  it("a timed-out member cannot run commands (send is stripped)", async () => {
    const { bob, g, gw, bobFrames, roll } = await live();
    await inGuild(g, (i) =>
      i.sql.exec("UPDATE members SET timeout_until = ?2 WHERE user_id = ?1", bob.userId, Date.now() + 60_000),
    );
    roll({ sides: 4 });
    expect(await waitFor(() => bobFrames.some((f) => f.type === "interaction-error" && f.code === "forbidden"))).toBe(
      true,
    );
    expect(gw.frames).toEqual([]);
  });

  it("5 per 10 s per person and 500 a day per server", async () => {
    const { g, gw, bobFrames, roll } = await live();
    for (let i = 0; i < 6; i++) roll({ sides: 6 });
    expect(
      await waitFor(() => bobFrames.some((f) => f.type === "interaction-error" && f.code === "rate_limited")),
    ).toBe(true);
    expect(gw.frames).toHaveLength(5);
    await inGuild(g, (i) => {
      i.botState.users.clear();
      i.botState.counters.set("interact", { day: new Date().toISOString().slice(0, 10), n: 500, saved: 500 });
    });
    bobFrames.length = 0;
    roll({ sides: 6 });
    expect(await waitFor(() => bobFrames.some((f) => f.code === "rate_limited"))).toBe(true);
    expect(gw.frames).toHaveLength(5);
  });

  it("the kill switch stops commands too", async () => {
    const { bob, g, gw, bobFrames, roll } = await live();
    await db.prepare("INSERT OR REPLACE INTO site_settings (key, value) VALUES ('bots', 'off')").run();
    await readSiteSettings(env as any, true); // the settings are cached for a few seconds
    await inGuild(g, (i) => (i.budget.at = 0));
    roll({ sides: 6 });
    expect(await waitFor(() => bobFrames.some((f) => f.type === "interaction-error" && f.code === "off"))).toBe(true);
    expect(gw.frames).toEqual([]);
    await db.prepare("DELETE FROM site_settings WHERE key = 'bots'").run();
    await readSiteSettings(env as any, true);
    void bob;
  });
});

describe("responses", () => {
  it("ephemeral goes to the invoker only and writes no message", async () => {
    const { bob, carol, g, gw, bobFrames, roll, bot } = await live();
    const carolSock = await connectMember(carol, g);
    roll({ sides: 6 });
    await waitFor(() => gw.frames.length > 0);
    const before = await inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM messages").one().n);
    const r = await botCall(bot.token, "POST", `/api/bots/interactions/${gw.frames[0].id}/response`, {
      content: "You rolled 4 @everyone",
      ephemeral: true,
    });
    expect(r.status).toBe(200);
    expect(await waitFor(() => bobFrames.some((f) => f.type === "interaction-response"))).toBe(true);
    const frame = bobFrames.find((f) => f.type === "interaction-response");
    expect(frame.content).not.toContain("@everyone");
    expect(frame).toMatchObject({ botName: "Dicey", command: "roll", channelId: g.channelId });
    await settle(100);
    expect(carolSock.frames.some((f) => f.type === "interaction-response")).toBe(false);
    expect(await inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM messages").one().n)).toBe(before);
    expect(bob.userId).toBeTruthy();
  });

  it("a response works once, then the interaction is gone; after the TTL it is 404", async () => {
    const { g, gw, roll, bot } = await live();
    roll({ sides: 6 });
    await waitFor(() => gw.frames.length > 0);
    const id = gw.frames[0].id;
    const url = `/api/bots/interactions/${id}/response`;
    expect((await botCall(bot.token, "POST", url, { content: "a", ephemeral: true })).status).toBe(200);
    expect((await botCall(bot.token, "POST", url, { content: "b", ephemeral: true })).status).toBe(404);
    roll({ sides: 6 });
    await waitFor(() => gw.frames.length > 1);
    await inGuild(g, (i) => i.botState.interactions.forEach((v: any) => (v.exp = Date.now() - 1)));
    expect(
      (
        await botCall(bot.token, "POST", `/api/bots/interactions/${gw.frames[1].id}/response`, {
          content: "late",
          ephemeral: true,
        })
      ).status,
    ).toBe(404);
    expect(
      (await botCall(bot.token, "POST", `/api/bots/interactions/${crypto.randomUUID()}/response`, { content: "x" }))
        .status,
    ).toBe(404);
  });

  it("another bot cannot answer someone else's interaction", async () => {
    const { boss, g, gw, roll } = await live();
    const other = await makeBot(boss, g, "Other");
    roll({ sides: 6 });
    await waitFor(() => gw.frames.length > 0);
    expect(
      (
        await botCall(other.token, "POST", `/api/bots/interactions/${gw.frames[0].id}/response`, {
          content: "x",
          ephemeral: true,
        })
      ).status,
    ).toBe(404);
  });

  it("public needs the channel switch; then it is one plaintext message by bot:<id> with the badge fields", async () => {
    const { bob, boss, g, gw, roll, bot } = await live();
    roll({ sides: 6 });
    await waitFor(() => gw.frames.length > 0);
    const url = `/api/bots/interactions/${gw.frames[0].id}/response`;
    const refused = await botCall(bot.token, "POST", url, { content: "public" });
    expect(refused.status).toBe(409);
    await allowPlain(boss, g);
    const ok = await botCall(bot.token, "POST", url, { content: "public <@x> @everyone" });
    expect(ok.status).toBe(200);
    const [m] = await messages(bob, g);
    expect(m).toMatchObject({ authorId: `bot:${bot.id}`, authorName: "Dicey", plain: true, epoch: 0 });
    expect(m.body).not.toMatch(/<@|@everyone/);
    expect(await inGuild(g, (i) => i.sql.exec("SELECT COUNT(*) AS n FROM mentions").one().n)).toBe(0);
  });
});

describe("bot messages", () => {
  it("need the post scope and the channel switch, share the caps with webhooks", async () => {
    const { boss, bob, g } = await setup();
    const cmdOnly = await makeBot(boss, g, "cmd", ["commands"]);
    const poster = await makeBot(boss, g, "poster", ["post"]);
    const body = { channelId: g.channelId, content: "hello" };
    expect((await botCall(cmdOnly.token, "POST", "/api/bots/messages", body)).status).toBe(403);
    expect((await botCall(poster.token, "POST", "/api/bots/messages", body)).status).toBe(409);
    await allowPlain(boss, g);
    expect((await botCall(poster.token, "POST", "/api/bots/messages", body)).status).toBe(201);
    expect(
      (await botCall(poster.token, "POST", "/api/bots/messages", { ...body, channelId: crypto.randomUUID() })).status,
    ).toBe(404);
    expect((await botCall(poster.token, "POST", "/api/bots/messages", { ...body, extra: 1 })).status).toBe(400);
    expect(
      (await botCall(poster.token, "POST", "/api/bots/messages", { ...body, content: "x".repeat(2001) })).status,
    ).toBe(400);
    expect((await messages(bob, g))[0].authorId).toBe(`bot:${poster.id}`);
    await inGuild(g, (i) =>
      i.botState.counters.set("guild-plain", { day: new Date().toISOString().slice(0, 10), n: 1000, saved: 1000 }),
    );
    const over = await botCall(poster.token, "POST", "/api/bots/messages", body);
    expect(over.status).toBe(429);
    expect(over.headers.get("Retry-After")).toBeTruthy();
  });

  it("a wrong, malformed or forged token is 401 and never reaches the Guild", async () => {
    const { boss, g } = await setup();
    const b = await makeBot(boss, g);
    const parts = b.token.split(".");
    const forged = [`${parts[0]}.${parts[1]}.${parts[2]}.${"A".repeat(43)}`, "Bearer x", "Bot a.b.c", ""];
    for (const t of forged) expect((await botCall(t, "PUT", "/api/bots/commands", { commands: [] })).status).toBe(401);
  });
});
