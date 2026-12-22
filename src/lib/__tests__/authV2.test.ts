import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KDF, type KeyBundle } from "../../../shared/types/authV2";
import { deriveKeys } from "../../../shared/crypto/kdf";
import { createAccountKeys } from "../../../shared/crypto/keys";
import { fromB64url, toB64url } from "../../../shared/crypto/bytes";
import { authKeyFor, changePassword, finishTwoFactor, signIn, signInWithPasskey, signUp, unlockKeys } from "../authV2";
import { clearIdentity, loadIdentity } from "../identity";

// Cheap server-side parameters keep the tests fast; the client must honour what the server says.
const params = { m: 64, t: 1, p: 1 };
const salt = toB64url(new Uint8Array(16).fill(5));
const user = { id: "u1", username: "alice" };

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
}
let calls: Call[];
let respond: (c: Call) => unknown;

beforeEach(async () => {
  calls = [];
  await clearIdentity();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const call = { url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null };
      calls.push(call);
      const out = respond(call);
      const status = out instanceof Error ? 400 : 200;
      return new Response(JSON.stringify(out instanceof Error ? { error: out.message } : out), { status });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const saltReply = { salt, ...params };

describe("sign up", () => {
  it("sends authKey and sealed keys, never the password, and returns the recovery key once", async () => {
    respond = (c) => (c.url.startsWith("/api/auth/register") ? { user, keys: c.body!.keys } : saltReply);
    const res = await signUp("alice", "Alice", "my secret passphrase 123", params);
    expect(res.user).toEqual(user);
    expect(res.recoveryKey).toMatch(/^([0-9A-Z]{7}-){7}[0-9A-Z]{7}$/);
    const reg = calls.find((c) => c.url === "/api/auth/register")!;
    const body = JSON.stringify(reg.body);
    expect(body).not.toContain("my secret passphrase");
    expect(Object.keys(reg.body!).sort()).toEqual(["authKey", "displayName", "keys", "salt", "username"]);
    expect(fromB64url(reg.body!.authKey as string)).toHaveLength(KDF.authKeyBytes);
    expect(fromB64url(reg.body!.salt as string)).toHaveLength(KDF.saltBytes);
    expect(body).not.toContain(res.recoveryKey);
    const id = await loadIdentity();
    expect(id?.identity.ed25519Private.extractable).toBe(false);
  });
});

describe("sign in", () => {
  async function account(password: string) {
    const k = await deriveKeys(password, salt, params);
    const made = await createAccountKeys(k.wrapKey);
    return { authKey: k.authKey, keys: made.bundle };
  }

  it("fetches the salt, sends only authKey and unwraps the identity", async () => {
    const acct = await account("correct horse battery");
    respond = (c) => (c.url.startsWith("/api/auth/salt") ? saltReply : { user, keys: acct.keys });
    const res = await signIn("alice", "correct horse battery");
    expect("user" in res && res.user).toEqual(user);
    expect(calls[0].url).toBe("/api/auth/salt?u=alice");
    expect(calls[1].body).toEqual({ username: "alice", authKey: acct.authKey });
    expect(JSON.stringify(calls[1].body)).not.toContain("correct horse");
    expect((await loadIdentity())?.identity.ed25519Public).toBe(acct.keys.ed25519);
  });

  it("passes the server's error through for a wrong password and stores nothing", async () => {
    respond = (c) => (c.url.startsWith("/api/auth/salt") ? saltReply : new Error("Wrong username or password."));
    await expect(signIn("alice", "wrong wrong wrong")).rejects.toThrow("Wrong username or password.");
    expect(await loadIdentity()).toBeNull();
  });

  it("refuses a bundle that does not open (tampered by the server)", async () => {
    const acct = await account("correct horse battery");
    const bad: KeyBundle = { ...acct.keys, wrapped: toB64url(new Uint8Array(124)) };
    respond = (c) => (c.url.startsWith("/api/auth/salt") ? saltReply : { user, keys: bad });
    await expect(signIn("alice", "correct horse battery")).rejects.toThrow();
    expect(await loadIdentity()).toBeNull();
  });

  it("keeps the wrapKey for the second step when two-step verification is on", async () => {
    const acct = await account("correct horse battery");
    respond = (c) => {
      if (c.url.startsWith("/api/auth/salt")) return saltReply;
      if (c.url === "/api/auth/login") return { twoFactor: true, challenge: "ch1" };
      return { user, keys: acct.keys };
    };
    const first = await signIn("alice", "correct horse battery");
    expect(first).toEqual({ twoFactor: true, challenge: "ch1" });
    expect(await loadIdentity()).toBeNull();
    const done = await finishTwoFactor("ch1", "123456");
    expect(done.user).toEqual(user);
    expect((await loadIdentity())?.identity.x25519Public).toBe(acct.keys.x25519);
  });
});

describe("change password", () => {
  it("rewraps for the new password and sends only derived values", async () => {
    const old = await deriveKeys("old passphrase here", salt, params);
    const made = await createAccountKeys(old.wrapKey);
    respond = (c) => (c.url.startsWith("/api/auth/salt") ? saltReply : { user, keys: made.bundle });
    await signIn("alice", "old passphrase here");
    calls = [];
    respond = (c) => (c.url.startsWith("/api/auth/salt") ? saltReply : { ok: true });
    await changePassword("alice", "old passphrase here", "new passphrase here", params);
    const post = calls.find((c) => c.url === "/api/account/password")!;
    expect(Object.keys(post.body!).sort()).toEqual(["currentAuthKey", "newAuthKey", "newSalt", "wrapped"]);
    expect(JSON.stringify(post.body)).not.toContain("passphrase");
    expect(post.body!.currentAuthKey).toBe(old.authKey);
    const next = await deriveKeys("new passphrase here", post.body!.newSalt as string, params);
    expect(post.body!.newAuthKey).toBe(next.authKey);
    const stored = (await loadIdentity())!.bundle;
    expect(stored.wrapped).toBe(post.body!.wrapped);
    expect(stored.x25519).toBe(made.bundle.x25519);
  });

  it("rejects a wrong current password before anything is sent", async () => {
    const old = await deriveKeys("old passphrase here", salt, params);
    const made = await createAccountKeys(old.wrapKey);
    respond = (c) => (c.url.startsWith("/api/auth/salt") ? saltReply : { user, keys: made.bundle });
    await signIn("alice", "old passphrase here");
    calls = [];
    respond = () => saltReply;
    await expect(changePassword("alice", "not the password", "new passphrase here", params)).rejects.toThrow();
    expect(calls.some((c) => c.url === "/api/account/password")).toBe(false);
  });
});

describe("passkey sign-in and re-authentication", () => {
  const rawId = new Uint8Array([1, 2, 3]).buffer;
  const assertion = {
    rawId,
    response: {
      clientDataJSON: new Uint8Array([9]).buffer,
      authenticatorData: new Uint8Array([8]).buffer,
      signature: new Uint8Array([7]).buffer,
      userHandle: new Uint8Array([6]).buffer,
    },
  };

  async function sealed(password: string) {
    const k = await deriveKeys(password, salt, params);
    return { keys: (await createAccountKeys(k.wrapKey)).bundle, authKey: k.authKey };
  }

  it("posts the assertion as base64url and hands back the sealed keys to unlock with the password", async () => {
    const acct = await sealed("correct horse battery");
    vi.stubGlobal("PublicKeyCredential", class {});
    vi.stubGlobal("navigator", { credentials: { get: vi.fn(async () => assertion) } });
    respond = (c) =>
      c.url === "/api/passkeys/login/options"
        ? { challenge: "AQID", rpId: "localhost", timeout: 1000, userVerification: "required" }
        : c.url === "/api/passkeys/login/verify"
          ? { user, keys: acct.keys, passwordNeeded: true }
          : saltReply;
    const res = await signInWithPasskey();
    expect(res).toEqual({ user, locked: acct.keys });
    const verify = calls.find((c) => c.url === "/api/passkeys/login/verify")!;
    expect(verify.body).toEqual({
      credentialId: "AQID",
      clientDataJSON: "CQ",
      authenticatorData: "CA",
      signature: "Bw",
      userHandle: "Bg",
    });
    expect(await loadIdentity()).toBeNull();
    await expect(unlockKeys("alice", "wrong wrong wrong", acct.keys)).rejects.toThrow();
    await unlockKeys("alice", "correct horse battery", acct.keys);
    expect((await loadIdentity())?.identity.x25519Public).toBe(acct.keys.x25519);
  });

  it("passkey plus two-step: the code step returns locked keys", async () => {
    const acct = await sealed("correct horse battery");
    vi.stubGlobal("PublicKeyCredential", class {});
    vi.stubGlobal("navigator", { credentials: { get: vi.fn(async () => assertion) } });
    respond = (c) =>
      c.url === "/api/passkeys/login/options"
        ? { challenge: "AQID", rpId: "localhost", timeout: 1000, userVerification: "required" }
        : c.url === "/api/passkeys/login/verify"
          ? { twoFactor: true, challenge: "ch2", passwordNeeded: true }
          : { user, keys: acct.keys };
    expect(await signInWithPasskey()).toEqual({ twoFactor: true, challenge: "ch2" });
    expect(await finishTwoFactor("ch2", "123456")).toEqual({ user, locked: acct.keys });
  });

  it("authKeyFor matches the key the server verified at sign-up", async () => {
    respond = () => saltReply;
    const k = await deriveKeys("correct horse battery", salt, params);
    expect(await authKeyFor("alice", "correct horse battery")).toBe(k.authKey);
  });

  it("change password restores the keys from the server when this device has none", async () => {
    const acct = await sealed("old passphrase here");
    respond = (c) =>
      c.url === "/api/account/keys"
        ? { keys: acct.keys }
        : c.url.startsWith("/api/auth/salt")
          ? saltReply
          : { ok: true };
    await changePassword("alice", "old passphrase here", "new passphrase here", params);
    expect(calls.some((c) => c.url === "/api/account/password")).toBe(true);
    expect((await loadIdentity())?.identity.ed25519Public).toBe(acct.keys.ed25519);
  });
});
