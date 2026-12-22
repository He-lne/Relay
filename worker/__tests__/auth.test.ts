import { beforeEach, describe, expect, it } from "vitest";
import { pepperSource } from "../authv2";
import {
  api,
  authKeyFor,
  db,
  fakeKeys,
  loginBody,
  newClient,
  PASSWORD,
  register,
  registerBody,
  SALT,
  totp,
} from "./helpers";

beforeEach(async () => {
  await db.batch([db.prepare("DELETE FROM rate_limits"), db.prepare("DELETE FROM users")]);
});

describe("register / login / logout / session", () => {
  it("registers, sets an HttpOnly session cookie and stores only a hash of the token", async () => {
    const c = newClient();
    const res = await api(c, "POST", "/api/auth/register", await registerBody("alice"));
    expect(res.status).toBe(201);
    expect(res.body.user.username).toBe("alice");
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^sid=.+; HttpOnly; Secure; SameSite=Lax; Path=\//);
    const token = cookie.split(";")[0].slice(4);
    const rows = await db.prepare("SELECT token_hash FROM sessions").all<{ token_hash: string }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].token_hash).not.toBe(token);
    expect(rows.results[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    const user = await db
      .prepare("SELECT auth_hash, kdf_salt FROM users")
      .first<{ auth_hash: string; kdf_salt: string }>();
    // HMAC-SHA256(pepper, authKey) as base64url: 43 chars, never the authKey itself.
    expect(user!.auth_hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(user!.auth_hash).not.toBe(await authKeyFor(PASSWORD));
    expect(user!.kdf_salt).toBe(SALT);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM user_keys").first("n")).toBe(1);
  });

  it("rejects duplicate usernames (case-insensitive) and bad usernames", async () => {
    await register("alice");
    expect((await api(newClient(), "POST", "/api/auth/register", await registerBody("ALICE"))).status).toBe(409);
    expect((await api(newClient(), "POST", "/api/auth/register", await registerBody("a b"))).status).toBe(400);
  });

  it("enforces exact sizes and rejects unknown fields on register", async () => {
    const good = await registerBody("bob");
    const post = (body: unknown) => api(newClient(), "POST", "/api/auth/register", body);
    expect((await post({ ...good, authKey: "short" })).status).toBe(400);
    expect((await post({ ...good, authKey: good.authKey + "A" })).status).toBe(400);
    expect((await post({ ...good, authKey: good.authKey + "=" })).status).toBe(400);
    expect((await post({ ...good, salt: good.authKey })).status).toBe(400);
    expect((await post({ ...good, password: "plaintext-is-not-accepted" })).status).toBe(400);
    expect((await post({ ...good, keys: { ...good.keys, extra: "x" } })).status).toBe(400);
    expect((await post({ ...good, keys: { ...good.keys, x25519: good.salt } })).status).toBe(400);
    expect((await post({ ...good, keys: { ...good.keys, wrapped: "AAAA" } })).status).toBe(400);
    expect((await post({ ...good, keys: { ...good.keys, recoveryWrapped: "A".repeat(2000) } })).status).toBe(400);
    expect((await post(good)).status).toBe(201);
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
    const res = await api(ok, "POST", "/api/auth/login", await loginBody("alice"));
    expect(res.status).toBe(200);
    expect((await api(ok, "GET", "/api/me")).status).toBe(200);

    const wrong = await api(newClient(), "POST", "/api/auth/login", await loginBody("alice", "nope-nope-nope"));
    const unknown = await api(newClient(), "POST", "/api/auth/login", await loginBody("ghost", "nope-nope-nope"));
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
    const login = await api(newClient(), "POST", "/api/auth/login", await loginBody("alice"));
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
      const res = await api(newClient(), "POST", "/api/auth/login", await loginBody("alice", "wrong-wrong-1"));
      expect(res.status).toBe(401);
    }
    const locked = await api(newClient(), "POST", "/api/auth/login", await loginBody("alice"));
    expect(locked.status).toBe(429);
  });

  it("locks an IP after 20 login attempts", async () => {
    const c = newClient();
    for (let i = 0; i < 20; i++) {
      const res = await api(c, "POST", "/api/auth/login", await loginBody(`user${i}`, "wrong-wrong-1"));
      expect(res.status).toBe(401);
    }
    expect((await api(c, "POST", "/api/auth/login", await loginBody("user99", "wrong-wrong-1"))).status).toBe(429);
  });

  it("limits sign-ups to 10 per IP per window", async () => {
    const c = newClient();
    for (let i = 0; i < 10; i++) {
      const res = await api(c, "POST", "/api/auth/register", await registerBody(`newuser${i}`));
      expect(res.status).toBe(201);
    }
    expect((await api(c, "POST", "/api/auth/register", await registerBody("newuser10"))).status).toBe(429);
  });
});

describe("2FA challenge", () => {
  async function enableTwoFactor() {
    const c = await register("alice");
    const setup = await api(c, "POST", "/api/account/2fa/setup", { authKey: await authKeyFor(PASSWORD) });
    expect(setup.status).toBe(200);
    const secret: string = setup.body.secret;
    const enable = await api(c, "POST", "/api/account/2fa/enable", { code: await totp(secret) });
    expect(enable.status).toBe(200);
    expect(enable.body.recoveryCodes).toHaveLength(8);
    return { secret, recoveryCodes: enable.body.recoveryCodes as string[] };
  }

  it("setup needs the password", async () => {
    const c = await register("alice");
    expect(
      (await api(c, "POST", "/api/account/2fa/setup", { authKey: await authKeyFor("wrong-wrong-1") })).status,
    ).toBe(400);
  });

  it("login returns a challenge (no session cookie) and the code completes it", async () => {
    const { secret } = await enableTwoFactor();
    const c = newClient();
    const step1 = await api(c, "POST", "/api/auth/login", await loginBody("alice"));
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
    const { body } = await api(c, "POST", "/api/auth/login", await loginBody("alice"));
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
    const { body } = await api(c, "POST", "/api/auth/login", await loginBody("alice"));
    await db
      .prepare("UPDATE login_challenges SET expires_at = ?1")
      .bind(Date.now() - 1)
      .run();
    expect((await api(c, "POST", "/api/auth/2fa", { challenge: body.challenge, code: "123456" })).status).toBe(401);
  });

  it("a recovery code works exactly once", async () => {
    const { recoveryCodes } = await enableTwoFactor();
    const first = newClient();
    const ch1 = await api(first, "POST", "/api/auth/login", await loginBody("alice"));
    const ok = await api(first, "POST", "/api/auth/2fa", { challenge: ch1.body.challenge, code: recoveryCodes[0] });
    expect(ok.status).toBe(200);

    const second = newClient();
    const ch2 = await api(second, "POST", "/api/auth/login", await loginBody("alice"));
    const reuse = await api(second, "POST", "/api/auth/2fa", { challenge: ch2.body.challenge, code: recoveryCodes[0] });
    expect(reuse.status).toBe(400);
  });
});

describe("salt endpoint", () => {
  it("returns the real salt for a user and a stable fake one for an unknown name, no-store", async () => {
    await register("alice");
    const real = await api(newClient(), "GET", "/api/auth/salt?u=alice");
    expect(real.status).toBe(200);
    expect(real.body).toEqual({ salt: SALT, m: 19456, t: 2, p: 1 });
    expect(real.headers.get("cache-control")).toBe("no-store");
    const a = await api(newClient(), "GET", "/api/auth/salt?u=ghost");
    const b = await api(newClient(), "GET", "/api/auth/salt?u=ghost");
    expect(a.body.salt).toBe(b.body.salt);
    expect(a.body.salt).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(a.body.salt).not.toBe((await api(newClient(), "GET", "/api/auth/salt?u=ghost2")).body.salt);
    expect({ m: a.body.m, t: a.body.t, p: a.body.p }).toEqual({ m: 19456, t: 2, p: 1 });
  });

  it("is rate limited per IP", async () => {
    const c = newClient();
    for (let i = 0; i < 120; i++) expect((await api(c, "GET", "/api/auth/salt?u=x")).status).toBe(200);
    expect((await api(c, "GET", "/api/auth/salt?u=x")).status).toBe(429);
  });
});

describe("keys", () => {
  it("login returns the sealed bundle; public keys need sign-in; unknown user is 404", async () => {
    await register("alice");
    const bob = await register("bob");
    const c = newClient();
    const res = await api(c, "POST", "/api/auth/login", await loginBody("alice"));
    expect(res.body.keys).toEqual(fakeKeys());
    expect((await api(newClient(), "GET", "/api/keys/alice")).status).toBe(401);
    const pub = await api(bob, "GET", "/api/keys/alice");
    expect(pub.status).toBe(200);
    expect(pub.body).toEqual({ x25519: fakeKeys().x25519, ed25519: fakeKeys().ed25519 });
    expect((await api(bob, "GET", "/api/keys/nobody")).status).toBe(404);
    expect((await api(c, "GET", "/api/account/keys")).body.keys).toEqual(fakeKeys());
  });
});

const NEW_SALT = "CQkJCQkJCQkJCQkJCQkJCQ";

describe("change password", () => {
  const body = async (current: string, next: string) => ({
    currentAuthKey: await authKeyFor(current),
    newAuthKey: await authKeyFor(next),
    newSalt: NEW_SALT,
    wrapped: fakeKeys().wrapped.replace(/^./, "Z"),
  });

  it("needs the current authKey, swaps credentials and signs out other devices", async () => {
    const a = await register("alice");
    const other = newClient();
    await api(other, "POST", "/api/auth/login", await loginBody("alice"));
    expect(
      (await api(a, "POST", "/api/account/password", await body("wrong-wrong-1", "brand-new-pass-1"))).status,
    ).toBe(400);
    expect((await api(a, "POST", "/api/account/password", await body(PASSWORD, "brand-new-pass-1"))).status).toBe(200);
    expect((await api(a, "GET", "/api/me")).status).toBe(200);
    expect((await api(other, "GET", "/api/me")).status).toBe(401);
    expect((await api(newClient(), "POST", "/api/auth/login", await loginBody("alice"))).status).toBe(401);
    const again = newClient();
    const ok = await api(again, "POST", "/api/auth/login", await loginBody("alice", "brand-new-pass-1"));
    expect(ok.status).toBe(200);
    expect(ok.body.keys.wrapped).toBe(fakeKeys().wrapped.replace(/^./, "Z"));
    expect(ok.body.keys.recoveryWrapped).toBe(fakeKeys().recoveryWrapped);
    expect((await api(again, "GET", "/api/auth/salt?u=alice")).body.salt).toBe(NEW_SALT);
  });

  it("refuses the same key, bad sizes and unknown fields", async () => {
    const a = await register("alice");
    expect((await api(a, "POST", "/api/account/password", await body(PASSWORD, PASSWORD))).status).toBe(400);
    expect(
      (await api(a, "POST", "/api/account/password", { ...(await body(PASSWORD, "x-y-z-123")), newSalt: "A" })).status,
    ).toBe(400);
    expect(
      (await api(a, "POST", "/api/account/password", { ...(await body(PASSWORD, "x-y-z-123")), password: "x" })).status,
    ).toBe(400);
  });
});

describe("login v2 hardening", () => {
  it("malformed, plaintext and missing authKeys are rejected like wrong ones (no 500)", async () => {
    await register("alice");
    for (const authKey of [undefined, "short", "A".repeat(44), 5, null]) {
      const res = await api(newClient(), "POST", "/api/auth/login", { username: "alice", authKey });
      expect(res.status).toBe(401);
    }
    expect((await api(newClient(), "POST", "/api/auth/login", { username: "alice", password: PASSWORD })).status).toBe(
      400,
    );
  });

  it("the pepper comes from the PEPPER secret; only MODE test/dev may fall back to the database; otherwise fail closed", async () => {
    const long = "x".repeat(44);
    expect(pepperSource({ PEPPER: long, MODE: undefined })).toBe("secret");
    expect(pepperSource({ PEPPER: long, MODE: "test" })).toBe("secret");
    expect(pepperSource({ PEPPER: undefined, MODE: "test" })).toBe("database");
    expect(pepperSource({ PEPPER: undefined, MODE: "dev" })).toBe("database");
    expect(() => pepperSource({ PEPPER: undefined, MODE: undefined })).toThrow(/not set/);
    expect(() => pepperSource({ PEPPER: undefined, MODE: "prod" })).toThrow(/not set/);
    expect(() => pepperSource({ PEPPER: "short", MODE: "test" })).toThrow(/too short/);
  });

  it("inline totp on login completes two-step in one request", async () => {
    const c = await register("alice");
    const setup = await api(c, "POST", "/api/account/2fa/setup", { authKey: await authKeyFor(PASSWORD) });
    await api(c, "POST", "/api/account/2fa/enable", { code: await totp(setup.body.secret) });
    const fresh = newClient();
    const bad = await api(fresh, "POST", "/api/auth/login", { ...(await loginBody("alice")), totp: "000000" });
    expect(bad.status).toBe(400);
    const ok = await api(fresh, "POST", "/api/auth/login", {
      ...(await loginBody("alice")),
      totp: await totp(setup.body.secret, 1),
    });
    expect(ok.status).toBe(200);
    expect(ok.body.keys).toEqual(fakeKeys());
  });
});
