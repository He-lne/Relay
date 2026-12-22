import { beforeEach, describe, expect, it } from "vitest";
import { api, db, register } from "./helpers";

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM blocks"),
    db.prepare("DELETE FROM users"),
  ]);
});

const DAY = 24 * 60 * 60 * 1000;
const patch = (c: Parameters<typeof api>[0], body: unknown) => api(c, "PATCH", "/api/account", body);

describe("live banners", () => {
  it("stores the allowed forms, shows them to others and refuses anything else", async () => {
    const a = await register("alice");
    const b = await register("bobby");
    for (const v of ["live:aurora", "live:sunset:shimmer", "live:#112233:#445566:pulse"]) {
      const r = await patch(a, { bannerColor: v });
      expect(r.status, v).toBe(200);
      expect(r.body.user.bannerColor).toBe(v);
    }
    expect((await api(b, "GET", `/api/users/${a.userId}`)).body.profile.bannerColor).toBe("live:#112233:#445566:pulse");
    for (const bad of ["live:nope", "live:aurora:spin", "live:#112233:url(x)", "live:__proto__", "x".repeat(41)])
      expect((await patch(a, { bannerColor: bad })).status, bad).toBe(400);
  });
});

describe("profile PATCH /api/account", () => {
  it("stores the new fields and returns them on me and on the profile card", async () => {
    const a = await register("alice");
    const b = await register("bobby");
    const at = Date.now() + DAY;
    const res = await patch(a, {
      pronouns: "she/her",
      statusEmoji: "🎮",
      statusText: "playing",
      statusExpiresAt: at,
      bannerColor: "#AABBCC",
      profileAccent: "#f80",
      bio: "x".repeat(300),
    });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      pronouns: "she/her",
      statusEmoji: "🎮",
      statusText: "playing",
      statusExpiresAt: at,
      bannerColor: "#aabbcc",
      profileAccent: "#f80",
    });
    for (const path of [`/api/users/${a.userId}`, `/api/users/${a.userId}/profile`]) {
      const card = await api(b, "GET", path);
      expect(card.status).toBe(200);
      expect(card.body.profile).toMatchObject({ pronouns: "she/her", statusEmoji: "🎮", bannerColor: "#aabbcc" });
      expect(card.body.profile.bio).toHaveLength(300);
    }
  });

  it("clears fields with null", async () => {
    const a = await register("alice");
    await patch(a, { pronouns: "they/them", bannerColor: "#fff", statusEmoji: "🙂" });
    const res = await patch(a, { pronouns: null, bannerColor: null, statusEmoji: null });
    expect(res.body.user).toMatchObject({ pronouns: null, bannerColor: null, statusEmoji: null });
  });

  it("rejects unknown fields, bad types and out-of-range values", async () => {
    const a = await register("alice");
    const cases: unknown[] = [
      { admin: true },
      { role: "admin" },
      { __proto__: { x: 1 }, constructor: 1 },
      { bio: "x".repeat(301) },
      { pronouns: "x".repeat(25) },
      { statusText: "x".repeat(71) },
      { statusEmoji: "ab" },
      { statusEmoji: "🙂🙂" },
      { statusEmoji: "🙂\u202E" },
      { statusEmoji: 5 },
      { statusExpiresAt: Date.now() - 1000 },
      { statusExpiresAt: Date.now() + 31 * DAY },
      { statusExpiresAt: "tomorrow" },
      { statusExpiresAt: 1.5 },
      { bannerColor: "red" },
      { bannerColor: "#12345" },
      { profileAccent: "#abc; background:url(x)" },
      { bannerColor: 5 },
      { displayName: "x".repeat(200) },
      { bio: { a: 1 } },
    ];
    for (const body of cases) expect((await patch(a, body)).status, JSON.stringify(body)).toBe(400);
  });

  it("strips hidden and bidi characters and collapses whitespace", async () => {
    const a = await register("alice");
    const res = await patch(a, {
      pronouns: "  he\u200B/\u202Ehim ",
      statusText: " a\u0000  b\u2066 ",
      displayName: "Al\u202Eice\u200B",
      bio: "l1\r\n\r\n\r\n\r\nl2\u200B",
    });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      pronouns: "he/him",
      statusText: "a b",
      displayName: "Alice",
      bio: "l1\n\nl2",
    });
  });

  it("rate limits profile edits at 20 per hour but not settings-only patches", async () => {
    const a = await register("alice");
    for (let i = 0; i < 20; i++) expect((await patch(a, { pronouns: `p${i}` })).status).toBe(200);
    expect((await patch(a, { pronouns: "one too many" })).status).toBe(429);
    expect((await patch(a, { settings: { bubbleColor: "violet" } })).status).not.toBe(429);
  });

  it("an expired status reads as empty and is not written back by a read", async () => {
    const a = await register("alice");
    const b = await register("bobby");
    await patch(a, { statusText: "busy", statusEmoji: "⏳", statusExpiresAt: Date.now() + DAY });
    await db
      .prepare("UPDATE users SET status_expires_at = ?2 WHERE id = ?1")
      .bind(a.userId, Date.now() - 1000)
      .run();
    const card = await api(b, "GET", `/api/users/${a.userId}`);
    expect(card.body.profile).toMatchObject({ statusText: "", statusEmoji: null, statusExpiresAt: null });
    expect((await api(a, "GET", "/api/me")).body.user).toMatchObject({ statusText: "", statusEmoji: null });
    const row = await db
      .prepare("SELECT status_text, status_expires_at FROM users WHERE id = ?1")
      .bind(a.userId)
      .first<any>();
    expect(row.status_text).toBe("busy"); // reads never write
    // the owner's next PATCH cleans it up
    await patch(a, { pronouns: "x" });
    const after = await db
      .prepare("SELECT status_text, status_emoji, status_expires_at FROM users WHERE id = ?1")
      .bind(a.userId)
      .first<any>();
    expect(after).toEqual({ status_text: "", status_emoji: null, status_expires_at: null });
  });

  it("a block hides the profile in both directions", async () => {
    const a = await register("alice");
    const b = await register("bobby");
    expect((await api(b, "GET", `/api/users/${a.userId}`)).status).toBe(200);
    await api(a, "POST", `/api/users/${b.userId}/block`);
    expect((await api(b, "GET", `/api/users/${a.userId}`)).status).toBe(404);
    expect((await api(a, "GET", `/api/users/${b.userId}/profile`)).status).toBe(404);
    expect((await api(a, "GET", `/api/users/${a.userId}`)).status).toBe(200);
  });
});

describe("settings blob 413", () => {
  it("answers blob_too_large for too many bytes and too many ids", async () => {
    const a = await register("alice");
    const big = await api(a, "PUT", "/api/settings", { blob: "x".repeat(16 * 1024 + 1), version: 0 });
    expect(big.status).toBe(413);
    expect(big.body).toMatchObject({ code: "blob_too_large" });
    const ids = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`${i}`.padStart(8, "a"), {}]));
    const many = await api(a, "PUT", "/api/settings", {
      blob: JSON.stringify({ v: 1, user: {}, userServer: ids, userChannel: {} }),
      version: 0,
    });
    expect(many.status).toBe(413);
    expect(many.body.code).toBe("blob_too_large");
    expect((await api(a, "PUT", "/api/settings", { blob: "x".repeat(16 * 1024), version: 0 })).status).toBe(200);
  });
});

describe("profile look", () => {
  it("stores only allowlisted values, shows them to others, and clears with null", async () => {
    const a = await register("alice");
    const b = await register("bobby");
    const r = await patch(a, {
      profileLook: {
        font: "serif",
        fx: "glow",
        frame: "neon",
        color: "g:#ff0000:#0000ff",
        evil: "<script>",
        links: [
          { label: "Site", url: "https://example.com/a" },
          { label: "bad", url: "javascript:alert(1)" },
        ],
      },
    });
    expect(r.status).toBe(200);
    const stored = JSON.parse(r.body.user.profileLook);
    expect(stored).toEqual({
      font: "serif",
      fx: "glow",
      frame: "neon",
      color: "g:#ff0000:#0000ff",
      links: [{ label: "Site", url: "https://example.com/a" }],
    });
    expect(r.body.user.profileLook).not.toContain("script");
    const seen = (await api(b, "GET", `/api/users/${a.userId}`)).body.profile.profileLook;
    expect(JSON.parse(seen).frame).toBe("neon");
    // The default look clears the column; null clears it too.
    expect((await patch(a, { profileLook: {} })).body.user.profileLook).toBeNull();
    await patch(a, { profileLook: { frame: "gold" } });
    expect((await patch(a, { profileLook: null })).body.user.profileLook).toBeNull();
  });
});
