import { beforeEach, describe, expect, it } from "vitest";
import { api, db, newClient, register } from "./helpers";

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM user_settings"),
    db.prepare("DELETE FROM site_settings"),
    db.prepare("DELETE FROM users"),
  ]);
});

async function makeAdmin(name: string, owner: boolean) {
  const c = await register(name);
  await db
    .prepare("UPDATE users SET role = 'admin', super_admin = ?2 WHERE id = ?1")
    .bind(c.userId, owner ? 1 : 0)
    .run();
  return c;
}

describe("user settings blob", () => {
  it("starts empty, round trips, and bumps the version", async () => {
    const a = await register("alice");
    expect((await api(a, "GET", "/api/settings")).body).toEqual({ blob: null, version: 0 });
    const first = await api(a, "PUT", "/api/settings", { blob: "sealed-1", version: 0 });
    expect(first).toMatchObject({ status: 200, body: { version: 1 } });
    const second = await api(a, "PUT", "/api/settings", { blob: "sealed-2", version: 1 });
    expect(second.body.version).toBe(2);
    expect((await api(a, "GET", "/api/settings")).body).toEqual({ blob: "sealed-2", version: 2 });
  });

  it("refuses a stale version with 409 and hands back the current document", async () => {
    const a = await register("alice");
    await api(a, "PUT", "/api/settings", { blob: "one", version: 0 });
    await api(a, "PUT", "/api/settings", { blob: "two", version: 1 });
    const stale = await api(a, "PUT", "/api/settings", { blob: "late", version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ blob: "two", version: 2 });
    const firstAgain = await api(a, "PUT", "/api/settings", { blob: "late", version: 0 });
    expect(firstAgain.status).toBe(409);
    expect((await api(a, "GET", "/api/settings")).body.blob).toBe("two");
  });

  it("keeps every user's document private", async () => {
    const [a, b] = [await register("alice"), await register("bobby")];
    await api(a, "PUT", "/api/settings", { blob: "alice-secret", version: 0 });
    expect((await api(b, "GET", "/api/settings")).body).toEqual({ blob: null, version: 0 });
    // bob writing version 0 creates his own row and cannot touch alice's
    expect((await api(b, "PUT", "/api/settings", { blob: "bob", version: 0 })).status).toBe(200);
    expect((await api(a, "GET", "/api/settings")).body.blob).toBe("alice-secret");
  });

  it("needs a session", async () => {
    const anon = newClient();
    expect((await api(anon, "GET", "/api/settings")).status).toBe(401);
    expect((await api(anon, "PUT", "/api/settings", { blob: "x", version: 0 })).status).toBe(401);
    expect((await api(anon, "GET", "/api/settings/app")).status).toBe(401);
  });

  it("rejects cross-origin writes", async () => {
    const a = await register("alice");
    const res = await api(a, "PUT", "/api/settings", { blob: "x", version: 0 }, { Origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect((await api(a, "GET", "/api/settings")).body.blob).toBeNull();
  });

  it("validates the body: type, size (16 KB of bytes), version", async () => {
    const a = await register("alice");
    expect((await api(a, "PUT", "/api/settings", { blob: 5, version: 0 })).status).toBe(400);
    expect((await api(a, "PUT", "/api/settings", { blob: "", version: 0 })).status).toBe(400);
    expect((await api(a, "PUT", "/api/settings", { blob: "x", version: -1 })).status).toBe(400);
    expect((await api(a, "PUT", "/api/settings", { blob: "x", version: 1.5 })).status).toBe(400);
    expect((await api(a, "PUT", "/api/settings", { blob: "x" })).status).toBe(400);
    expect((await api(a, "PUT", "/api/settings", { blob: "x".repeat(16_384), version: 0 })).status).toBe(200);
    expect((await api(a, "PUT", "/api/settings", { blob: "x".repeat(16_385), version: 1 })).status).toBe(413);
    // 8200 two-byte characters are under the character cap but over the byte cap
    expect((await api(a, "PUT", "/api/settings", { blob: "é".repeat(8_200), version: 1 })).status).toBe(413);
    expect((await api(a, "PUT", "/api/settings", { blob: "x".repeat(100_000), version: 1 })).status).toBe(413);
  });

  it("is rate limited", async () => {
    const a = await register("alice");
    let last = 200;
    for (let i = 0; i < 62; i++) last = (await api(a, "PUT", "/api/settings", { blob: `v${i}`, version: i })).status;
    expect(last).toBe(429);
  });

  it("is removed with the account", async () => {
    const a = await register("alice");
    await api(a, "PUT", "/api/settings", { blob: "x", version: 0 });
    await db.prepare("DELETE FROM users WHERE id = ?1").bind(a.userId).run();
    const n = await db.prepare("SELECT COUNT(*) AS n FROM user_settings").first<{ n: number }>();
    expect(n!.n).toBe(0);
  });
});

describe("app settings", () => {
  it("any signed-in user reads the defaults", async () => {
    const a = await register("alice");
    expect((await api(a, "GET", "/api/settings/app")).body).toEqual({
      values: { registrationOpen: true, maintenance: false },
    });
  });

  it("only the owner may write; everyone else gets 404", async () => {
    const [user, admin, owner] = [
      await register("alice"),
      await makeAdmin("adminy", false),
      await makeAdmin("grimm", true),
    ];
    const body = { set: { registrationOpen: false } };
    expect((await api(newClient(), "PUT", "/api/settings/app", body)).status).toBe(401);
    expect((await api(user, "PUT", "/api/settings/app", body)).status).toBe(404);
    expect((await api(admin, "PUT", "/api/settings/app", body)).status).toBe(404);
    expect((await api(owner, "GET", "/api/settings/app")).body.values.registrationOpen).toBe(true);
    const ok = await api(owner, "PUT", "/api/settings/app", body);
    expect(ok.status).toBe(200);
    expect(ok.body.values.registrationOpen).toBe(false);
    expect((await api(user, "GET", "/api/settings/app")).body.values.registrationOpen).toBe(false);
    await api(owner, "PUT", "/api/settings/app", { set: { registrationOpen: true } }); // site cache lives 5 s
  });

  it("really closes sign-ups (same store the rest of the app reads) and is audited", async () => {
    const owner = await makeAdmin("grimm", true);
    await api(owner, "PUT", "/api/settings/app", { set: { registrationOpen: false } });
    const site = await api(newClient(), "GET", "/api/site");
    expect(site.body.site.registrationOpen).toBe(false);
    const row = await db
      .prepare("SELECT details FROM admin_audit WHERE action = 'settings.app'")
      .first<{ details: string }>();
    expect(row?.details).toBe("registrationOpen=false");
    // the Worker caches site settings for 5 s; reopen so later tests can register
    await api(owner, "PUT", "/api/settings/app", { set: { registrationOpen: true } });
  });

  it("rejects unknown keys, user-only keys, wrong types and empty changes", async () => {
    const owner = await makeAdmin("grimm", true);
    const put = (set: unknown) => api(owner, "PUT", "/api/settings/app", { set });
    expect((await put({ evil: true })).status).toBe(400);
    expect((await put({ theme: "dark" })).status).toBe(400);
    expect((await put({ registrationOpen: "no" })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    expect((await put([])).status).toBe(400);
    expect((await put({ registrationOpen: true })).status).toBe(200);
  });
});
