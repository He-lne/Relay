import { beforeEach, describe, expect, it } from "vitest";
import { api, authKeyFor, db, newClient, PASSWORD, register, totp, type Client } from "./helpers";

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM users"),
    db.prepare("DELETE FROM webauthn_challenges"),
  ]);
});

// ---- a synthetic authenticator: ES256 key, CBOR, authData, clientDataJSON ----

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const sha = async (d: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", d));

function cborHead(major: number, n: number): Uint8Array {
  if (n < 24) return Uint8Array.of((major << 5) | n);
  if (n < 256) return Uint8Array.of((major << 5) | 24, n);
  return Uint8Array.of((major << 5) | 25, n >> 8, n & 255);
}
const cInt = (n: number) => (n >= 0 ? cborHead(0, n) : cborHead(1, -1 - n));
const cBytes = (b: Uint8Array) => concat(cborHead(2, b.length), b);
const cText = (s: string) => concat(cborHead(3, s.length), enc.encode(s));
const cMap = (...pairs: Uint8Array[]) => concat(cborHead(5, pairs.length / 2), ...pairs);

const HOST = "relay.test";
const ORIGIN = "https://relay.test";
const UP_UV = 0x05;

function derFromRaw(raw: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let v = b.slice(i);
    if (v[0] & 0x80) v = concat(Uint8Array.of(0), v);
    return concat(Uint8Array.of(2, v.length), v);
  };
  const body = concat(int(raw.slice(0, 32)), int(raw.slice(32)));
  return concat(Uint8Array.of(0x30, body.length), body);
}

class Authenticator {
  credId = crypto.getRandomValues(new Uint8Array(32));
  counter = 0;
  keys!: CryptoKeyPair;
  x!: Uint8Array;
  y!: Uint8Array;

  static async create() {
    const a = new Authenticator();
    a.keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const raw = new Uint8Array((await crypto.subtle.exportKey("raw", a.keys.publicKey)) as ArrayBuffer);
    a.x = raw.slice(1, 33);
    a.y = raw.slice(33);
    return a;
  }

  clientData(type: string, challenge: string, origin = ORIGIN) {
    return enc.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  async authData(opts: { flags?: number; host?: string; attested?: boolean } = {}) {
    const head = concat(
      await sha(enc.encode(opts.host ?? HOST)),
      Uint8Array.of(opts.flags ?? (opts.attested ? UP_UV | 0x40 : UP_UV)),
      Uint8Array.of(0, 0, 0, 0).map((_, i) => (this.counter >> (8 * (3 - i))) & 255),
    );
    if (!opts.attested) return head;
    const cose = cMap(
      cInt(1),
      cInt(2),
      cInt(3),
      cInt(-7),
      cInt(-1),
      cInt(1),
      cInt(-2),
      cBytes(this.x),
      cInt(-3),
      cBytes(this.y),
    );
    return concat(head, new Uint8Array(16), Uint8Array.of(0, this.credId.length), this.credId, cose);
  }

  async attestation(challenge: string, opts: { flags?: number; host?: string; origin?: string; fmt?: string } = {}) {
    const authData = await this.authData({ ...opts, attested: true });
    const attObj = cMap(
      cText("fmt"),
      cText(opts.fmt ?? "none"),
      cText("attStmt"),
      cMap(),
      cText("authData"),
      cBytes(authData),
    );
    return {
      credentialId: b64url(this.credId),
      clientDataJSON: b64url(this.clientData("webauthn.create", challenge, opts.origin)),
      attestationObject: b64url(attObj),
    };
  }

  async assertion(
    challenge: string,
    opts: { flags?: number; host?: string; origin?: string; userHandle?: string } = {},
  ) {
    const authData = await this.authData(opts);
    const clientDataJSON = this.clientData("webauthn.get", challenge, opts.origin);
    const signed = concat(authData, await sha(clientDataJSON));
    const raw = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.keys.privateKey, signed),
    );
    return {
      credentialId: b64url(this.credId),
      clientDataJSON: b64url(clientDataJSON),
      authenticatorData: b64url(authData),
      signature: b64url(derFromRaw(raw)),
      ...(opts.userHandle ? { userHandle: opts.userHandle } : {}),
    };
  }
}

async function addPasskey(c: Client, auth: Authenticator, name = "Laptop") {
  const opts = await api(c, "POST", "/api/passkeys/register/options", { authKey: await authKeyFor(PASSWORD) });
  expect(opts.status).toBe(200);
  const res = await api(c, "POST", "/api/passkeys/register/verify", {
    ...(await auth.attestation(opts.body.challenge)),
    name,
  });
  return { opts: opts.body, res };
}

async function loginOptions(c = newClient()) {
  const res = await api(c, "POST", "/api/passkeys/login/options", {});
  expect(res.status).toBe(200);
  return res.body.challenge as string;
}

describe("passkey registration", () => {
  it("returns WebAuthn options: ES256, none attestation, UV required, host as rpId", async () => {
    const c = await register("alice");
    const { opts } = await addPasskey(c, await Authenticator.create());
    expect(opts.rp.id).toBe(HOST);
    expect(opts.pubKeyCredParams).toEqual([{ type: "public-key", alg: -7 }]);
    expect(opts.attestation).toBe("none");
    expect(opts.authenticatorSelection.userVerification).toBe("required");
    expect(opts.user.name).toBe("alice");
    expect(unb64(opts.challenge)).toHaveLength(32);
  });

  it("needs a session and the password again", async () => {
    const c = await register("alice");
    expect(
      (await api(newClient(), "POST", "/api/passkeys/register/options", { authKey: await authKeyFor(PASSWORD) }))
        .status,
    ).toBe(401);
    expect(
      (await api(c, "POST", "/api/passkeys/register/options", { authKey: await authKeyFor("nope-nope-1") })).status,
    ).toBe(400);
    expect((await api(c, "POST", "/api/passkeys/register/options", {})).status).toBe(400);
  });

  it("registers, lists, renames and deletes a passkey (only the owner can)", async () => {
    const c = await register("alice");
    const { res } = await addPasskey(c, await Authenticator.create());
    expect(res.status).toBe(201);
    const list = await api(c, "GET", "/api/passkeys");
    expect(list.body.passkeys).toHaveLength(1);
    expect(list.body.passkeys[0]).toMatchObject({ name: "Laptop", lastUsedAt: null });
    expect(JSON.stringify(list.body)).not.toContain("public");
    const id = list.body.passkeys[0].id;
    const bob = await register("bob");
    expect((await api(bob, "DELETE", `/api/passkeys/${id}`, { authKey: await authKeyFor(PASSWORD) })).status).toBe(404);
    expect((await api(bob, "PATCH", `/api/passkeys/${id}`, { name: "x" })).status).toBe(404);
    expect((await api(c, "PATCH", `/api/passkeys/${id}`, { name: "Phone" })).status).toBe(200);
    expect((await api(c, "GET", "/api/passkeys")).body.passkeys[0].name).toBe("Phone");
    // a stolen session without the password cannot remove it
    expect((await api(c, "DELETE", `/api/passkeys/${id}`, {})).status).toBe(400);
    expect(
      (await api(c, "DELETE", `/api/passkeys/${id}`, { authKey: await authKeyFor("nope-nope-1") })).status,
    ).not.toBe(200);
    expect((await api(c, "GET", "/api/passkeys")).body.passkeys).toHaveLength(1);
    expect((await api(c, "DELETE", `/api/passkeys/${id}`, { authKey: await authKeyFor(PASSWORD) })).status).toBe(200);
    expect((await api(c, "GET", "/api/passkeys")).body.passkeys).toHaveLength(0);
  });

  it("rejects wrong origin, wrong rpId, missing UV, other formats, replayed or foreign challenges", async () => {
    const c = await register("alice");
    const a = await Authenticator.create();
    const fresh = async () =>
      (await api(c, "POST", "/api/passkeys/register/options", { authKey: await authKeyFor(PASSWORD) })).body
        .challenge as string;
    const verify = (body: unknown) => api(c, "POST", "/api/passkeys/register/verify", body);

    expect((await verify(await a.attestation(await fresh(), { origin: "https://evil.example" }))).status).toBe(400);
    expect((await verify(await a.attestation(await fresh(), { host: "evil.example" }))).status).toBe(400);
    expect((await verify(await a.attestation(await fresh(), { flags: 0x41 }))).status).toBe(400); // no UV
    expect((await verify(await a.attestation(await fresh(), { fmt: "packed" }))).status).toBe(400);
    expect((await verify(await a.attestation("A".repeat(43)))).status).toBe(400); // never issued

    const good = await fresh();
    expect((await verify(await a.attestation(good))).status).toBe(201);
    expect((await verify(await a.attestation(good))).status).toBe(400); // single use

    // A challenge issued to another user cannot be spent by this one.
    const bob = await register("bob");
    const bobChallenge = (
      await api(bob, "POST", "/api/passkeys/register/options", { authKey: await authKeyFor(PASSWORD) })
    ).body.challenge;
    expect((await verify(await (await Authenticator.create()).attestation(bobChallenge))).status).toBe(400);
  });

  it("refuses a mismatched credential id and an already-registered credential", async () => {
    const c = await register("alice");
    const a = await Authenticator.create();
    const opts = await api(c, "POST", "/api/passkeys/register/options", { authKey: await authKeyFor(PASSWORD) });
    const att = await a.attestation(opts.body.challenge);
    expect(
      (await api(c, "POST", "/api/passkeys/register/verify", { ...att, credentialId: b64url(new Uint8Array(32)) }))
        .status,
    ).toBe(400);
    const { res } = await addPasskey(c, a);
    expect(res.status).toBe(201);
    const second = await addPasskey(c, a);
    expect(second.res.status).toBe(409);
  });

  it("caps passkeys at 10 per account", async () => {
    const c = await register("alice");
    expect((await addPasskey(c, await Authenticator.create())).res.status).toBe(201);
    for (let i = 0; i < 9; i++) {
      await db
        .prepare(
          "INSERT INTO passkey_credentials (id, user_id, cred_id, public_key, name, created_at) VALUES (?1, ?2, ?3, 'k', 'x', 1)",
        )
        .bind(crypto.randomUUID(), c.userId, `fake${i}`)
        .run();
    }
    const opts = await api(c, "POST", "/api/passkeys/register/options", { authKey: await authKeyFor(PASSWORD) });
    expect(opts.status).toBe(400);
  });
});

describe("passkey sign-in", () => {
  async function setup() {
    const c = await register("alice");
    const auth = await Authenticator.create();
    await addPasskey(c, auth);
    return { auth, userId: c.userId! };
  }

  it("signs in with a valid assertion: session cookie, sealed keys, and a 'password needed' flag", async () => {
    const { auth } = await setup();
    const c = newClient();
    auth.counter = 1;
    const res = await api(c, "POST", "/api/passkeys/login/verify", await auth.assertion(await loginOptions(c)));
    expect(res.status).toBe(200);
    expect(res.body.user.username).toBe("alice");
    expect(res.body.passwordNeeded).toBe(true);
    expect(res.body.keys.wrapped).toBeTruthy();
    expect((await api(c, "GET", "/api/me")).status).toBe(200);
    const row = await db
      .prepare("SELECT counter, last_used_at FROM passkey_credentials")
      .first<{ counter: number; last_used_at: number }>();
    expect(row!.counter).toBe(1);
    expect(row!.last_used_at).toBeGreaterThan(0);
  });

  it("works with a user handle and synced passkeys that always report counter 0", async () => {
    const { auth, userId } = await setup();
    const c = newClient();
    const res = await api(
      c,
      "POST",
      "/api/passkeys/login/verify",
      await auth.assertion(await loginOptions(c), { userHandle: b64url(enc.encode(userId)) }),
    );
    expect(res.status).toBe(200);
    const c2 = newClient();
    expect(
      (await api(c2, "POST", "/api/passkeys/login/verify", await auth.assertion(await loginOptions(c2)))).status,
    ).toBe(200);
  });

  it("a challenge is single use, expires after 5 minutes, and must exist", async () => {
    const { auth } = await setup();
    const challenge = await loginOptions();
    expect((await api(newClient(), "POST", "/api/passkeys/login/verify", await auth.assertion(challenge))).status).toBe(
      200,
    );
    expect((await api(newClient(), "POST", "/api/passkeys/login/verify", await auth.assertion(challenge))).status).toBe(
      400,
    );
    const stale = await loginOptions();
    await db
      .prepare("UPDATE webauthn_challenges SET expires_at = ?1")
      .bind(Date.now() - 1)
      .run();
    expect((await api(newClient(), "POST", "/api/passkeys/login/verify", await auth.assertion(stale))).status).toBe(
      400,
    );
    expect(
      (await api(newClient(), "POST", "/api/passkeys/login/verify", await auth.assertion("B".repeat(43)))).status,
    ).toBe(400);
  });

  it("expired challenges are swept in the same write that issues the next one", async () => {
    await loginOptions();
    await db
      .prepare("UPDATE webauthn_challenges SET expires_at = ?1")
      .bind(Date.now() - 1)
      .run();
    await loginOptions();
    const n = await db.prepare("SELECT COUNT(*) AS n FROM webauthn_challenges").first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it("rejects wrong origin, wrong rpId, missing user verification, tampered or foreign signatures", async () => {
    const { auth } = await setup();
    const verify = async (opts: Parameters<Authenticator["assertion"]>[1]) =>
      (await api(newClient(), "POST", "/api/passkeys/login/verify", await auth.assertion(await loginOptions(), opts)))
        .status;
    expect(await verify({ origin: "https://evil.example" })).toBe(400);
    expect(await verify({ host: "evil.example" })).toBe(400);
    expect(await verify({ flags: 0x01 })).toBe(400);
    expect(await verify({ flags: 0x04 })).toBe(400);

    const bad = await auth.assertion(await loginOptions());
    const sig = unb64(bad.signature);
    sig[sig.length - 1] ^= 1;
    expect(
      (await api(newClient(), "POST", "/api/passkeys/login/verify", { ...bad, signature: b64url(sig) })).status,
    ).toBe(401);

    const attacker = await Authenticator.create();
    attacker.credId = auth.credId;
    expect(
      (await api(newClient(), "POST", "/api/passkeys/login/verify", await attacker.assertion(await loginOptions())))
        .status,
    ).toBe(401);

    const unknown = await Authenticator.create();
    expect(
      (await api(newClient(), "POST", "/api/passkeys/login/verify", await unknown.assertion(await loginOptions())))
        .status,
    ).toBe(401);
  });

  it("refuses a user handle that belongs to someone else", async () => {
    const { auth } = await setup();
    const res = await api(
      newClient(),
      "POST",
      "/api/passkeys/login/verify",
      await auth.assertion(await loginOptions(), { userHandle: b64url(enc.encode("someone-else")) }),
    );
    expect(res.status).toBe(400);
  });

  it("refuses a counter that does not increase (cloned authenticator)", async () => {
    const { auth } = await setup();
    auth.counter = 5;
    expect(
      (await api(newClient(), "POST", "/api/passkeys/login/verify", await auth.assertion(await loginOptions()))).status,
    ).toBe(200);
    auth.counter = 5;
    expect(
      (await api(newClient(), "POST", "/api/passkeys/login/verify", await auth.assertion(await loginOptions()))).status,
    ).toBe(401);
    auth.counter = 4;
    expect(
      (await api(newClient(), "POST", "/api/passkeys/login/verify", await auth.assertion(await loginOptions()))).status,
    ).toBe(401);
    auth.counter = 6;
    expect(
      (await api(newClient(), "POST", "/api/passkeys/login/verify", await auth.assertion(await loginOptions()))).status,
    ).toBe(200);
  });

  it("a deleted passkey no longer works; a suspended account is refused", async () => {
    const { auth } = await setup();
    await db.prepare("UPDATE users SET suspended_at = ?1").bind(Date.now()).run();
    expect(
      (await api(newClient(), "POST", "/api/passkeys/login/verify", await auth.assertion(await loginOptions()))).status,
    ).toBe(403);
    await db.prepare("DELETE FROM passkey_credentials").run();
    expect(
      (await api(newClient(), "POST", "/api/passkeys/login/verify", await auth.assertion(await loginOptions()))).status,
    ).toBe(401);
  });

  it("an account with two-step verification still has to answer it after the passkey", async () => {
    const c = await register("alice");
    const auth = await Authenticator.create();
    await addPasskey(c, auth);
    const setupRes = await api(c, "POST", "/api/account/2fa/setup", { authKey: await authKeyFor(PASSWORD) });
    await api(c, "POST", "/api/account/2fa/enable", { code: await totp(setupRes.body.secret) });

    const fresh = newClient();
    const step1 = await api(fresh, "POST", "/api/passkeys/login/verify", await auth.assertion(await loginOptions()));
    expect(step1.status).toBe(200);
    expect(step1.body.twoFactor).toBe(true);
    expect(step1.body.passwordNeeded).toBe(true);
    expect(step1.headers.get("set-cookie")).toBeNull();
    expect((await api(fresh, "GET", "/api/me")).status).toBe(401);
    const step2 = await api(fresh, "POST", "/api/auth/2fa", {
      challenge: step1.body.challenge,
      code: await totp(setupRes.body.secret, 1),
    });
    expect(step2.status).toBe(200);
    expect(step2.body.keys.wrapped).toBeTruthy();
  });

  it("rate limits options per IP and rejects unknown fields", async () => {
    const c = newClient();
    for (let i = 0; i < 30; i++) expect((await api(c, "POST", "/api/passkeys/login/options", {})).status).toBe(200);
    expect((await api(c, "POST", "/api/passkeys/login/options", {})).status).toBe(429);
    const { auth } = await setup();
    const body = { ...(await auth.assertion(await loginOptions())), extra: 1 };
    expect((await api(newClient(), "POST", "/api/passkeys/login/verify", body)).status).toBe(400);
  });
});
