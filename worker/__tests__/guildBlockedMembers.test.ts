import { beforeEach, describe, expect, it } from "vitest";
import { api, db } from "./helpers";
import { addToGuild, makeGuild, registerMember } from "./guild-helpers";

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM blocks"),
    db.prepare("DELETE FROM guild_members"),
    db.prepare("DELETE FROM guilds"),
    db.prepare("DELETE FROM users"),
  ]);
});

describe("GET /members hides profile extras while a block exists (either direction)", () => {
  it("pronouns, status and banner vanish for the blocker and for the blocked person", async () => {
    const [owner, bob, carol] = await Promise.all(
      ["own", "bob", "car"].map((n) => registerMember(n + Math.random().toString(36).slice(2, 7))),
    );
    const g = await makeGuild(owner);
    await addToGuild(owner, bob, g);
    await addToGuild(owner, carol, g);
    expect(
      (await api(bob, "PATCH", "/api/account", { pronouns: "he/him", statusText: "busy", bannerColor: "#112233" }))
        .status,
    ).toBe(200);
    const view = async (who: typeof owner) => {
      const r = await api(who, "GET", `/api/guilds/${g.guildId}/members`);
      return r.body.users.find((u: { id: string }) => u.id === bob.userId);
    };
    expect(await view(carol)).toMatchObject({ pronouns: "he/him", statusText: "busy", bannerColor: "#112233" });
    // carol blocks bob: she no longer sees the extras ...
    await db
      .prepare("INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?1, ?2, ?3)")
      .bind(carol.userId, bob.userId, Date.now())
      .run();
    expect(await view(carol)).toMatchObject({ pronouns: null, statusText: "", bannerColor: null });
    // ... and neither does bob see carol's.
    expect(await view(owner)).toMatchObject({ pronouns: "he/him" });
    expect(await view(bob)).toMatchObject({ pronouns: "he/him" });
  });
});
