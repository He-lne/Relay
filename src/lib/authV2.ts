import { getPasskeyAssertion } from "./passkeys";
import { KDF, type KeyBundle } from "../../shared/types/authV2";
import type { Me } from "../../shared/types";
import { translate } from "../i18n";
import { api } from "./api";
import { clearIdentity, loadIdentity, saveIdentity } from "./identity";

/**
 * Login v2, client side. The password is stretched in the browser (Argon2id) into an authKey (sent) and a wrapKey (kept in
 * memory only, for the length of one sign-in or password change). The crypto modules are dynamic imports, so Argon2 and
 * the key code stay out of the main bundle.
 */

type Params = { m: number; t: number; p: number };
const kdf = () => import("../../shared/crypto/kdf");
const keys = () => import("../../shared/crypto/keys");

/** Parameters for new accounts and password changes. Tests pass cheaper ones. */
const CURRENT: Params = { m: KDF.memoryKiB, t: KDF.passes, p: KDF.parallelism };

/** Parameters from the server are never trusted below what we ship, or a hostile server could make us derive weak keys (unit tests use cheap ones). */
const saltParams = (s: { m: number; t: number; p: number }): Params => {
  if (import.meta.env.MODE !== "test" && (s.m < CURRENT.m || s.t < CURRENT.t || s.p < CURRENT.p)) {
    throw new Error(translate("auth.keysFailed"));
  }
  return { m: s.m, t: s.t, p: s.p };
};

/** Second step of a sign-in with two-step verification: the wrapKey waits here, in memory, until the code is accepted. */
let pending: { challenge: string; wrapKey: CryptoKey; expires: number } | null = null;
const PENDING_MS = 5 * 60_000;

async function open(bundle: KeyBundle, wrapKey: CryptoKey): Promise<void> {
  const identity = await (await keys()).unwrapIdentity(bundle, wrapKey);
  await saveIdentity(identity, bundle);
}

export async function signUp(
  username: string,
  displayName: string,
  password: string,
  params: Params = CURRENT,
): Promise<{ user: Me; recoveryKey: string }> {
  const { deriveKeys, newSalt } = await kdf();
  const { toB64url } = await import("../../shared/crypto/bytes");
  const salt = toB64url(newSalt());
  const { authKey, wrapKey } = await deriveKeys(password, salt, params);
  const made = await (await keys()).createAccountKeys(wrapKey);
  const res = await api.register({ username, displayName, authKey, salt, keys: made.bundle });
  await saveIdentity(made.identity, made.bundle);
  return { user: res.user, recoveryKey: made.recoveryKey };
}

export async function signIn(
  username: string,
  password: string,
): Promise<{ user: Me } | { twoFactor: true; challenge: string }> {
  const s = await api.salt(username);
  const { deriveKeys } = await kdf();
  const { authKey, wrapKey } = await deriveKeys(password, s.salt, saltParams(s));
  const res = await api.login({ username, authKey });
  if ("twoFactor" in res) {
    pending = { challenge: res.challenge, wrapKey, expires: Date.now() + PENDING_MS };
    return res;
  }
  await open(res.keys, wrapKey);
  return { user: res.user };
}

/** `locked`: the session is open but the keys are still sealed (signed in with a passkey): ask for the password. */
export type Opened = { user: Me; locked?: KeyBundle };

export async function finishTwoFactor(challenge: string, code: string): Promise<Opened> {
  const held = pending && pending.challenge === challenge && pending.expires > Date.now() ? pending : null;
  const res = await api.verifyLogin(challenge, code);
  pending = null;
  if (!held) return { user: res.user, locked: res.keys };
  await open(res.keys, held.wrapKey);
  return { user: res.user };
}

export function cancelTwoFactor(): void {
  pending = null;
}

/** Passkey sign-in: proves possession of the passkey; the password is still needed to open the sealed keys. */
export async function signInWithPasskey(): Promise<Opened | { twoFactor: true; challenge: string }> {
  const res = await api.passkeys.loginVerify(await getPasskeyAssertion());
  pending = null;
  if ("twoFactor" in res) return { twoFactor: true, challenge: res.challenge };
  return { user: res.user, locked: res.keys };
}

/** Opens sealed keys with the password (after a passkey sign-in). Throws a friendly error when it does not fit. */
export async function unlockKeys(username: string, password: string, bundle: KeyBundle): Promise<void> {
  const s = await api.salt(username);
  const { deriveKeys } = await kdf();
  const { wrapKey } = await deriveKeys(password, s.salt, saltParams(s));
  try {
    await open(bundle, wrapKey);
  } catch {
    throw new Error(translate("auth.unlock.wrong"));
  }
}

/** The authKey for a password, to re-authenticate sensitive actions (2FA changes, passkeys, account deletion). */
export async function authKeyFor(username: string, password: string): Promise<string> {
  const s = await api.salt(username);
  const { deriveKeys } = await kdf();
  return (await deriveKeys(password, s.salt, saltParams(s))).authKey;
}

/** Throws before sending anything if the current password does not open the stored keys. */
export async function changePassword(
  username: string,
  current: string,
  next: string,
  params: Params = CURRENT,
): Promise<void> {
  // The bundle is on this device; if not (cleared storage), ask the server for the sealed copy.
  const bundle = (await loadIdentity())?.bundle ?? (await api.account.keys()).keys;
  const [{ deriveKeys, newSalt }, { rewrapIdentity }, { toB64url }] = await Promise.all([
    kdf(),
    keys(),
    import("../../shared/crypto/bytes"),
  ]);
  const s = await api.salt(username);
  const old = await deriveKeys(current, s.salt, saltParams(s));
  const salt = toB64url(newSalt());
  const fresh = await deriveKeys(next, salt, params);
  const wrapped = await rewrapIdentity(bundle, old.wrapKey, fresh.wrapKey);
  await api.account.changePassword({
    currentAuthKey: old.authKey,
    newAuthKey: fresh.authKey,
    newSalt: salt,
    wrapped,
  });
  await open({ ...bundle, wrapped }, fresh.wrapKey);
}

/** Admin creates or resets an account: credentials derived here, never the password. The recovery key is for the account holder. */
export async function makeCredentials(
  password: string,
  params: Params = CURRENT,
): Promise<{ authKey: string; salt: string; keys: KeyBundle; recoveryKey: string }> {
  const { deriveKeys, newSalt } = await kdf();
  const { toB64url } = await import("../../shared/crypto/bytes");
  const salt = toB64url(newSalt());
  const { authKey, wrapKey } = await deriveKeys(password, salt, params);
  const made = await (await keys()).createAccountKeys(wrapKey);
  return { authKey, salt, keys: made.bundle, recoveryKey: made.recoveryKey };
}

/** Called on sign-out: the private keys leave memory and IndexedDB. */
export async function forgetIdentity(): Promise<void> {
  pending = null;
  await clearIdentity();
}
