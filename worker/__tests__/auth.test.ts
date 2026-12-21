import { beforeEach, describe, expect, it } from "vitest";
import { api, db, newClient, PASSWORD, register, totp } from "./helpers";

beforeEach(async () => {
  await db.batch([db.prepare("DELETE FROM rate_limits"), db.prepare("DELETE FROM users")]);
});

describe("register / login / logout / session", () => {
  it("registers, sets an HttpOnly session cookie and stores only a hash of the token", async () => {
    const c = newClient();
    const res = await api(c, "POST", "/api/auth/register", { username: "alice", password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.body.user.username).toBe("alice");
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^sid=.+; HttpOnly; Secure; SameSite=Lax; Path=\//);
    const token = cookie.split(";")[0].slice(4);
    const rows = await db.prepare("SELECT token_hash FROM sessions").all<{ token_hash: string }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].token_hash).not.toBe(token);
    expect(rows.results[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    const user = await db.prepare("SELECT password_hash FROM users").first<{ password_hash: string }>();
    expect(user!.password_hash).toMatch(/^pbkdf2\$100000\$/);
    expect(user!.password_hash).not.toContain(PASSWORD);
  });

  it("rejects duplicate usernames (case-insensitive), bad usernames and weak passwords", async () => {
    await register("alice");
    expect(
      (await api(newClient(), "POST", "/api/auth/register", { username: "ALICE", password: PASSWORD })).status,
    ).toBe(409);
    expect((await api(newClient(), "POST", "/api/auth/register", { username: "a b", password: PASSWORD })).status).toBe(
      400,
    );
    expect(
      (await api(newClient(), "POST", "/api/auth/register", { username: "bob", password: "password123" })).status,
    ).toBe(400);
    expect((await api(newClient(), "POST", "/api/auth/register", { username: "bob", password: "short" })).status).toBe(
      400,
    );
  });

  it("answers /api/me with the user when signed in and 401 otherwise", async () => {
    const c = await register("alice");
    const me = await api(c, "GET", "/api/me");
    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe("alice");
    expect((await api(newClient(), "GET", "/api/me")).status).toBe(401);
  });

  it("logs in with the right password and rejects the wrong one or an unknown user identically", async () => {
    await register("alice");
    const ok = newClient();
    const res = await api(ok, "POST", "/api/auth/login", { username: "alice", password: PASSWORD });
    expect(res.status).toBe(200);
    expect((await api(ok, "GET", "/api/me")).status).toBe(200);

    const wrong = await api(newClient(), "POST", "/api/auth/login", { username: "alice", password: "nope-nope-nope" });
    const unknown = await api(newClient(), "POST", "/api/auth/login", {
      username: "ghost",
      password: "nope-nope-nope",
    });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toBe(unknown.body.error);
  });

  it("logout deletes the server session and clears the cookie", async () => {
    const c = await register("alice");
    const stolen = c.cookie;
    const out = await api(c, "POST", "/api/auth/logout");
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    const replay = newClient();
    replay.cookie = stolen;
    expect((await api(replay, "GET", "/api/me")).status).toBe(401);
  });

  it("a suspended user cannot use an existing session or log in", async () => {
    const c = await register("alice");
    await db.prepare("UPDATE users SET suspended_at = ?1").bind(Date.now()).run();
    expect((await api(c, "GET", "/api/me")).status).toBe(401);
    const login = await api(newClient(), "POST", "/api/auth/login", { username: "alice", password: PASSWORD });
    expect(login.status).toBe(403);
  });

  it("an expired session is refused", async () => {
    const c = await register("alice");
    await db
      .prepare("UPDATE sessions SET expires_at = ?1")
      .bind(Date.now() - 1000)
      .run();
    expect((await api(c, "GET", "/api/me")).status).toBe(401);
  });

  it("requires a JSON body", async () => {
    const res = await api(newClient(), "POST", "/api/auth/login", undefined);
    expect(res.status).toBe(415);
  });
});

describe("lockout (rate limits)", () => {
  it("locks a username after 10 wrong passwords, even from new IPs, and then refuses the right one", async () => {
    await register("alice");
    for (let i = 0; i < 10; i++) {
      const res = await api(newClient(), "POST", "/api/auth/login", { username: "alice", password: "wrong-wrong-1" });
      expect(res.status).toBe(401);
    }
    const locked = await api(newClient(), "POST", "/api/auth/login", { username: "alice", password: PASSWORD });
    expect(locked.status).toBe(429);
  });

  it("locks an IP after 20 login attempts", async () => {
    const c = newClient();
    for (let i = 0; i < 20; i++) {
      const res = await api(c, "POST", "/api/auth/login", { username: `user${i}`, password: "wrong-wrong-1" });
      expect(res.status).toBe(401);
    }
    expect((await api(c, "POST", "/api/auth/login", { username: "user99", password: "wrong-wrong-1" })).status).toBe(
      429,
    );
  });

  it("limits sign-ups to 10 per IP per window", async () => {
    const c = newClient();
    for (let i = 0; i < 10; i++) {
      const res = await api(c, "POST", "/api/auth/register", { username: `newuser${i}`, password: PASSWORD });
      expect(res.status).toBe(201);
    }
    expect((await api(c, "POST", "/api/auth/register", { username: "newuser10", password: PASSWORD })).status).toBe(
      429,
    );
  });
});

describe("2FA challenge", () => {
  async function enableTwoFactor() {
    const c = await register("alice");
    const setup = await api(c, "POST", "/api/account/2fa/setup", { password: PASSWORD });
    expect(setup.status).toBe(200);
    const secret: string = setup.body.secret;
    const enable = await api(c, "POST", "/api/account/2fa/enable", { code: await totp(secret) });
    expect(enable.status).toBe(200);
    expect(enable.body.recoveryCodes).toHaveLength(8);
    return { secret, recoveryCodes: enable.body.recoveryCodes as string[] };
  }

  it("setup needs the password", async () => {
    const c = await register("alice");
    expect((await api(c, "POST", "/api/account/2fa/setup", { password: "wrong-wrong-1" })).status).toBe(400);
  });

  it("login returns a challenge (no session cookie) and the code completes it", async () => {
    const { secret } = await enableTwoFactor();
    const c = newClient();
    const step1 = await api(c, "POST", "/api/auth/login", { username: "alice", password: PASSWORD });
    expect(step1.status).toBe(200);
    expect(step1.body.twoFactor).toBe(true);
    expect(step1.headers.get("set-cookie")).toBeNull();
    expect((await api(c, "GET", "/api/me")).status).toBe(401);

    // Enabling used the current time step; a login must present a newer one (anti-replay).
    const step2 = await api(c, "POST", "/api/auth/2fa", {
      challenge: step1.body.challenge,
      code: await totp(secret, 1),
    });
    expect(step2.status).toBe(200);
    expect(step2.body.user.username).toBe("alice");
    expect((await api(c, "GET", "/api/me")).status).toBe(200);
  });

  it("a wrong code is refused; 5 wrong codes kill the challenge", async () => {
    const { secret } = await enableTwoFactor();
    const c = newClient();
    const { body } = await api(c, "POST", "/api/auth/login", { username: "alice", password: PASSWORD });
    for (let i = 0; i < 4; i++) {
      expect((await api(c, "POST", "/api/auth/2fa", { challenge: body.challenge, code: "000000" })).status).toBe(400);
    }
    expect((await api(c, "POST", "/api/auth/2fa", { challenge: body.challenge, code: "000000" })).status).toBe(401);
    // The challenge is gone: even the right code no longer works.
    const late = await api(c, "POST", "/api/auth/2fa", { challenge: body.challenge, code: await totp(secret, 1) });
    expect(late.status).toBe(401);
  });

  it("an unknown or expired challenge is refused", async () => {
    await enableTwoFactor();
    expect((await api(newClient(), "POST", "/api/auth/2fa", { challenge: "NOPE", code: "123456" })).status).toBe(401);
    const c = newClient();
    const { body } = await api(c, "POST", "/api/auth/login", { username: "alice", password: PASSWORD });
    await db
      .prepare("UPDATE login_challenges SET expires_at = ?1")
      .bind(Date.now() - 1)
      .run();
    expect((await api(c, "POST", "/api/auth/2fa", { challenge: body.challenge, code: "123456" })).status).toBe(401);
  });

  it("a recovery code works exactly once", async () => {
    const { recoveryCodes } = await enableTwoFactor();
    const first = newClient();
    const ch1 = await api(first, "POST", "/api/auth/login", { username: "alice", password: PASSWORD });
    const ok = await api(first, "POST", "/api/auth/2fa", { challenge: ch1.body.challenge, code: recoveryCodes[0] });
    expect(ok.status).toBe(200);

    const second = newClient();
    const ch2 = await api(second, "POST", "/api/auth/login", { username: "alice", password: PASSWORD });
    const reuse = await api(second, "POST", "/api/auth/2fa", { challenge: ch2.body.challenge, code: recoveryCodes[0] });
    expect(reuse.status).toBe(400);
  });
});
