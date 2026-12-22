import { beforeEach, describe, expect, it } from "vitest";
import { P } from "../../shared/permissions";
import { api, db } from "./helpers";
import { addToGuild, base, inGuild, makeGuild, registerMember, reset, roleFor, say } from "./guild-mod-helpers";

beforeEach(reset);

async function setup() {
  const [owner, mod, bob, carol, stranger] = await Promise.all(
    ["owner", "moddy", "bobby", "carol", "stranger"].map(registerMember),
  );
  const g = await makeGuild(owner);
  for (const m of [mod, bob, carol]) await addToGuild(owner, m, g);
  await roleFor(owner, g, mod, "Mods", P.view | P.send | P.kick | P.ban);
  return { owner, mod, bob, carol, stranger, g };
}
const ban = (m: any, g: any, body: unknown) => api(m, "POST", `${base(g)}/bans`, body);
const audit = async (m: any, g: any) => (await api(m, "GET", `${base(g)}/audit`)).body.entries as any[];

describe("ban reasons and the list", () => {
  it("stores a reason (trimmed to 120), lists it with who banned, and writes an audit row", async () => {
    const { owner, mod, bob, g } = await setup();
    const reason = "x".repeat(500);
    expect((await ban(mod, g, { userId: bob.userId, reason })).status).toBe(400); // schema cap 400
    const res = await ban(mod, g, { userId: bob.userId, reason: "x".repeat(200) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ rotationNeeded: true, purged: 0, morePurge: false });
    const list = (await api(mod, "GET", `${base(g)}/bans`)).body.bans;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ userId: bob.userId, bannedBy: mod.userId });
    expect(list[0].reason).toHaveLength(120);
    const [row] = await audit(owner, g);
    expect(row).toMatchObject({ action: "member.ban", actor: mod.userId, target: bob.userId });
    expect(row.meta.purged).toBe(0);
    expect((await api(bob, "GET", `${base(g)}/channels/${g.channelId}/messages`)).status).toBe(404);
  });

  it("unban needs the ban bit, removes the row and is audited", async () => {
    const { owner, mod, bob, carol, g } = await setup();
    await ban(mod, g, { userId: bob.userId });
    expect((await api(carol, "DELETE", `${base(g)}/bans/${bob.userId}`)).status).toBe(403);
    expect((await api(mod, "DELETE", `${base(g)}/bans/${bob.userId}`)).status).toBe(200);
    expect((await api(mod, "GET", `${base(g)}/bans`)).body.bans).toEqual([]);
    expect((await audit(owner, g))[0].action).toBe("member.unban");
  });
});

describe("who can be banned", () => {
  it("needs ban, never yourself, never the owner or an equal or higher role", async () => {
    const { owner, mod, bob, carol, g } = await setup();
    expect((await ban(carol, g, { userId: bob.userId })).status).toBe(403);
    expect((await ban(mod, g, { userId: mod.userId })).status).toBe(400);
    expect((await ban(mod, g, { userId: owner.userId })).status).toBe(403);
    await roleFor(owner, g, bob, "Higher", P.view | P.send);
    expect((await ban(mod, g, { userId: bob.userId })).status).toBe(403);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM guild_bans").first<{ n: number }>())!.n).toBe(0);
  });

  it("can ban in advance someone who is not a member; they cannot join afterwards", async () => {
    const { owner, mod, stranger, g } = await setup();
    expect((await ban(mod, g, { userId: stranger.userId, reason: "known troll" })).status).toBe(200);
    const code = (await api(owner, "POST", `${base(g)}/invites`, {})).body.invite.code;
    expect((await api(stranger, "POST", `/api/guilds/invite/${code}/join`, { accept: true })).status).toBe(403);
    expect((await ban(mod, g, { userId: crypto.randomUUID() })).status).toBe(404); // not a user at all
  });

  it("revokes the banned or kicked member's live invites", async () => {
    const { owner, mod, bob, carol, g } = await setup();
    await api(bob, "POST", `${base(g)}/invites`, {});
    await api(carol, "POST", `${base(g)}/invites`, {});
    const count = async () => (await db.prepare("SELECT COUNT(*) AS n FROM guild_invites").first<{ n: number }>())!.n;
    const before = await count();
    await api(mod, "DELETE", `${base(g)}/members/${bob.userId}`, { reason: "bye" });
    expect(await count()).toBe(before - 1);
    await ban(mod, g, { userId: carol.userId });
    expect(await count()).toBe(before - 2);
    const kick = (await audit(owner, g)).find((e) => e.action === "member.kick");
    expect(kick.meta.reason).toBe("bye");
  });
});

describe("purge on ban", () => {
  it("deletes only that author's messages inside the window (0 keeps, 1 and 24 hours)", async () => {
    const { owner, mod, bob, g } = await setup();
    await say(bob, g, "old");
    const keep = (await say(owner, g, "owner stays")).body.message.id;
    await inGuild(g, (i) =>
      i.sql.exec(
        "UPDATE messages SET created_at = ?1 WHERE id = (SELECT MIN(id) FROM messages)",
        Date.now() - 2 * 3_600_000,
      ),
    );
    await say(bob, g, "fresh1");
    await say(bob, g, "fresh2");
    expect((await ban(mod, g, { userId: bob.userId, purgeHours: 5 })).status).toBe(400);
    const res = await ban(mod, g, { userId: bob.userId, purgeHours: 1 });
    expect(res.body).toMatchObject({ purged: 2, morePurge: false });
    const left = (await api(owner, "GET", `${base(g)}/channels/${g.channelId}/messages`)).body.messages;
    expect(left).toHaveLength(2);
    expect(left.map((m: any) => m.id)).toContain(keep);
    expect((await audit(owner, g))[0].meta.purged).toBe(2);
  });

  it("is capped at 200 messages per call, reports the rest, and a repeat finishes the job", async () => {
    const { owner, bob, g } = await setup();
    await inGuild(g, (i) => {
      const idx = i.authorIdx(bob.userId);
      for (let n = 0; n < 250; n++)
        i.sql.exec(
          "INSERT INTO messages (channel_id, author, body, created_at, epoch, client_id) VALUES (?1, ?2, 'e2e1.x.y', ?3, 1, 'c')",
          g.channelId,
          idx,
          Date.now(),
        );
    });
    const rows = await inGuild(g, async (i) => {
      let written = 0;
      const orig = i.sql.exec.bind(i.sql);
      i.sql.exec = (...a: any[]) => {
        const c = orig(...a);
        written += c.rowsWritten ?? 0;
        return c;
      };
      const r = await i.banMember(owner.userId, bob.userId, "spam wave", 24);
      i.sql.exec = orig;
      return { r, written };
    });
    expect(rows.r).toMatchObject({ purged: 200, morePurge: true });
    expect(rows.written).toBeLessThanOrEqual(200 * 3 + 20); // message row + its index entry, plus bounded extras
    const again = await ban(owner, g, { userId: bob.userId, purgeHours: 24 });
    expect(again.body).toMatchObject({ purged: 50, morePurge: false });
  });
});
