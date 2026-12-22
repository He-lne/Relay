import { argon2idAsync } from "@noble/hashes/argon2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { KDF } from "../types/authV2";
import { fromB64url, randomBytes, toB64url, type Bytes } from "./bytes";

/**
 * Password -> Argon2id (64 B) -> HKDF-SHA256 -> authKey (sent to the server) + wrapKey (never leaves the browser).
 * Pure JS (@noble/hashes), no WASM, so the strict CSP stays. Load this module with a dynamic import: it is its own chunk.
 */

export const AUTH_INFO = "relay/v1/auth-key";
export const WRAP_INFO = "relay/v1/wrap-key";

export interface KdfParams {
  m: number;
  t: number;
  p: number;
}

/** A server (or an attacker in front of it) must not be able to make the browser burn minutes or gigabytes. */
const MAX = { m: 65536, t: 6, p: 4 };

const enc = new TextEncoder();

export function newSalt(): Bytes {
  return randomBytes(KDF.saltBytes);
}

export async function deriveKeyBytes(
  password: string,
  salt: Uint8Array,
  params: KdfParams,
): Promise<{ auth: Uint8Array; wrap: Uint8Array }> {
  const { m, t, p } = params;
  if (!(Number.isInteger(m) && Number.isInteger(t) && Number.isInteger(p))) throw new Error("bad kdf params");
  if (m < 8 * p || m > MAX.m || t < 1 || t > MAX.t || p < 1 || p > MAX.p) throw new Error("bad kdf params");
  if (salt.length !== KDF.saltBytes) throw new Error("bad salt");
  // NFKC so the same password typed on another keyboard or OS derives the same keys.
  const master = await argon2idAsync(enc.encode(password.normalize("NFKC")), salt, { m, t, p, dkLen: 64 });
  const auth = hkdf(sha256, master, undefined, enc.encode(AUTH_INFO), KDF.authKeyBytes);
  const wrap = hkdf(sha256, master, undefined, enc.encode(WRAP_INFO), 32);
  master.fill(0);
  return { auth, wrap };
}

export interface DerivedKeys {
  /** base64url, 32 B: the only secret-derived value the server ever sees. */
  authKey: string;
  /** AES-GCM, non-extractable: seals the identity private keys. Keep it in memory only. */
  wrapKey: CryptoKey;
}

export async function deriveKeys(password: string, saltB64: string, params: KdfParams): Promise<DerivedKeys> {
  const { auth, wrap } = await deriveKeyBytes(password, fromB64url(saltB64), params);
  const authKey = toB64url(auth);
  const wrapKey = await crypto.subtle.importKey("raw", wrap as Bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  auth.fill(0);
  wrap.fill(0);
  return { authKey, wrapKey };
}
