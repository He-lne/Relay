import { runInDurableObject, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { P } from "../../shared/permissions";
import { api, db } from "./helpers";
import { addToGuild, makeGuild, openSocket, registerMember, type TestGuild } from "./guild-helpers";

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM usage_daily"),
    db.prepare("DELETE FROM guild_members"),
    db.prepare("DELETE FROM guilds"),
    db.prepare("DELETE FROM users"),
  ]);
});

async function setup() {
  const owner = await registerMember("owner");
  const [mod, bob, carol] = [
    await registerMember("modmod"),
    await registerMember("bobby"),
    await registerMember("carol"),
  ];
  const g = await makeGuild(owner);
  for (const m of [mod, bob, carol]) await addToGuild(owner, m, g);
  return { owner, mod, bob, carol, g };
}
const nick = (c: Parameters<typeof api>[0], g: TestGuild, target: string, nickname: unknown) =>
  api(c, "PATCH", `/api/guilds/${g.guildId}/members/${target}/nickname`, { nickname });
const members = async (c: Parameters<typeof api>[0], g: TestGuild) =>
  (await api(c, "GET", `/api/guilds/${g.guildId}/members`)).body;

describe("per-server nickname", () => {
  it("anyone sets and clears their own, and it rides the members payload with profile fields but no bio", async () => {
    const { bob, carol, g } = await setup();
    await api(bob, "PATCH", "/api/account", { pronouns: "he/him", statusText: "hi", bio: "secret bio" });
    const res = await nick(bob, g, bob.userId, "  Bobby\u200B Tables  ");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ nickname: "Bobby Tables" });
    const list = await members(carol, g);
    expect(list.members.find((x: any) => x.userId === bob.userId).nickname).toBe("Bobby Tables");
    expect(list.members.find((x: any) => x.userId === carol.userId).nickname).toBeNull();
    const u = list.users.find((x: any) => x.id === bob.userId);
    expect(u).toMatchObject({ pronouns: "he/him", statusText: "hi" });
    expect(u).not.toHaveProperty("bio");
    expect((await nick(bob, g, bob.userId, null)).body).toEqual({ nickname: null });
    expect((await members(carol, g)).members.find((x: any) => x.userId === bob.userId).nickname).toBeNull();
  });

  it("filters an expired status out of the members payload", async () => {
    const { bob, carol, g } = await setup();
    await api(bob, "PATCH", "/api/account", {
      statusText: "away",
      statusEmoji: "⏳",
      statusExpiresAt: Date.now() + 60_000,
    });
    await db
      .prepare("UPDATE users SET status_expires_at = ?2 WHERE id = ?1")
      .bind(bob.userId, Date.now() - 5)
      .run();
    const u = (await members(carol, g)).users.find((x: any) => x.id === bob.userId);
    expect(u).toMatchObject({ statusText: "", statusEmoji: null, statusExpiresAt: null });
  });

  it("others need manageRoles AND to outrank the target; the owner is exempt", async () => {
    const { owner, mod, bob, carol, g } = await setup();
    expect((await nick(bob, g, carol.userId, "Nope")).status).toBe(403); // no permission at all
    for (const bit of ["manageMessages", "kick", "ban", "invite", "manageServer", "manageChannels"] as const) {
      const r = await api(owner, "POST", `/api/guilds/${g.guildId}/roles`, {
        name: `r-${bit}`,
        color: "#112233",
        perms: P[bit] | P.view,
      });
      await api(owner, "PUT", `/api/guilds/${g.guildId}/members/${bob.userId}/roles/${r.body.role.id}`, { add: true });
    }
    expect((await nick(bob, g, carol.userId, "Nope")).status).toBe(403); // other bits are not enough
    const role = await api(owner, "POST", `/api/guilds/${g.guildId}/roles`, {
      name: "Mods",
      color: "#ff8800",
      perms: P.manageRoles | P.view,
    });
    await api(owner, "PUT", `/api/guilds/${g.guildId}/members/${mod.userId}/roles/${role.body.role.id}`, { add: true });
    expect((await nick(mod, g, carol.userId, "Carrie")).status).toBe(200);
    expect((await nick(mod, g, owner.userId, "King")).status).toBe(403); // cannot touch the owner
    expect((await nick(mod, g, mod.userId, "Modmod2")).status).toBe(200); // self is always fine
    // equal rank: bob gets the same role, mod can no longer rename him
    await api(owner, "PUT", `/api/guilds/${g.guildId}/members/${bob.userId}/roles/${role.body.role.id}`, { add: true });
    expect((await nick(mod, g, bob.userId, "Bobbo")).status).toBe(403);
    expect((await nick(owner, g, bob.userId, "Bobbo")).status).toBe(200);
  });

  it("rejects hostile and impersonating nicknames", async () => {
    const { owner, bob, carol, g } = await setup();
    await api(owner, "PATCH", "/api/account", { displayName: "The Boss" });
    await db.prepare("DELETE FROM rate_limits").run();
    for (const bad of ["", "   ", "\u200B\u202E", "x".repeat(33), "ａ".repeat(33), 5, {}, ["a"]]) {
      expect((await nick(bob, g, bob.userId, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await api(bob, "PATCH", `/api/guilds/${g.guildId}/members/${bob.userId}/nickname`, {})).status).toBe(400);
    expect(
      (await api(bob, "PATCH", `/api/guilds/${g.guildId}/members/${bob.userId}/nickname`, { nickname: "a", x: 1 }))
        .status,
    ).toBe(400);
    // impersonation: username, display name, another nickname, with case/width/look-alike tricks
    for (const clash of ["OWNER", "Ｏｗｎｅｒ", "оwner", "o.w.n.e.r", "the boss", "THE\u200BBOSS", "carol", "CАROL"]) {
      await db.prepare("DELETE FROM rate_limits").run(); // failed tries count against the hourly cap
      const r = await nick(bob, g, bob.userId, clash);
      expect(r.status, clash).toBe(409);
      expect(r.body.code).toBe("nickname_taken");
    }
    await db.prepare("DELETE FROM rate_limits").run();
    await nick(carol, g, carol.userId, "Caz");
    expect((await nick(bob, g, bob.userId, "CAZ")).status).toBe(409);
    expect((await nick(bob, g, bob.userId, "Bobby")).status).toBe(200); // your own name is yours
    expect((await nick(bob, g, bob.userId, "bobby")).status).toBe(200);
  });

  it("the Guild itself refuses two members the same folded nickname (race past the Worker check)", async () => {
    const { bob, carol, g } = await setup();
    const ns = (env as any).GUILD as { get(id: unknown): any; idFromName(n: string): unknown };
    const stub = ns.get(ns.idFromName(g.guildId));
    expect(await stub.setNickname(bob.userId, bob.userId, "Zed")).toBeUndefined();
    const r = await stub.setNickname(carol.userId, carol.userId, "ＺＥＤ");
    expect(r.__guildError).toEqual([409, "Someone in this server already uses that name.", "nickname_taken"]);
    expect(await stub.setNickname(bob.userId, bob.userId, "zed")).toBeUndefined(); // your own is yours
  });

  it("rate limits: 10 an hour for yourself", async () => {
    const { bob, g } = await setup();
    for (let i = 0; i < 10; i++) expect((await nick(bob, g, bob.userId, `Name ${i}`)).status).toBe(200);
    expect((await nick(bob, g, bob.userId, "One more")).status).toBe(429);
  });

  it("strangers and non-members get 404, and leaving clears it", async () => {
    const { bob, carol, g } = await setup();
    const stranger = await registerMember("stranger");
    expect((await nick(stranger, g, stranger.userId, "Hi")).status).toBe(404);
    expect((await nick(bob, g, stranger.userId, "Hi")).status).toBe(403);
    await nick(carol, g, carol.userId, "Caz");
    expect((await api(carol, "POST", `/api/guilds/${g.guildId}/leave`)).status).toBe(200);
    const ns = (env as any).GUILD as { get(id: unknown): unknown; idFromName(n: string): unknown };
    await (runInDurableObject as any)(ns.get(ns.idFromName(g.guildId)), async (i: any) => {
      expect(i.sql.exec("SELECT 1 FROM members WHERE user_id = ?1", carol.userId).toArray()).toHaveLength(0);
    });
  });

  it("clearing and re-adding the column is idempotent, and a member-nick event reaches sockets", async () => {
    const { bob, carol, g } = await setup();
    const res = await openSocket(carol, g.guildId);
    const ws = res.webSocket!;
    ws.accept();
    const got: any[] = [];
    ws.addEventListener("message", (e) => got.push(JSON.parse(e.data as string)));
    await nick(bob, g, bob.userId, "Bobster");
    await new Promise((r) => setTimeout(r, 50));
    expect(got).toContainEqual({ type: "member-nick", userId: bob.userId, nickname: "Bobster" });
    ws.close();
    const ns = (env as any).GUILD as { get(id: unknown): unknown; idFromName(n: string): unknown };
    await (runInDurableObject as any)(ns.get(ns.idFromName(g.guildId)), async (i: any) => {
      const { ensureStructureSchema } = await import("../guild-structure");
      ensureStructureSchema(i.sql);
      ensureStructureSchema(i.sql);
    });
  });
});
