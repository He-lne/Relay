import type { KeyBundle, PublicKeys } from "../types/authV2";
import { compareBytes, concat, fromB64url, randomBytes, toB64url, type Bytes } from "./bytes";

/**
 * Identity keys, key wrapping, recovery key and safety numbers. WebCrypto only, no dependencies.
 *
 * Non-extractable limit: WebCrypto can only wrap a key that was created extractable, so the PKCS8 bytes exist in memory
 * briefly while an account is created and when the keys are unwrapped. We import them again as non-extractable
 * CryptoKeys for the session, then zero the bytes. Anything running in the page during that moment could read them
 * (the strict CSP and trusted-types policy are the mitigation); after it, no script can read the private keys.
 */

const enc = new TextEncoder();
const IV_BYTES = 12;
const PUB_BYTES = 32;
const PKCS8_BYTES = 48; // X25519 and Ed25519 PKCS8 are both 48 bytes (16 byte header + 32 byte seed)
const AAD_LABEL = enc.encode("relay/v1/identity");
const RECOVERY_INFO = enc.encode("relay/v1/recovery-wrap");

export interface SessionIdentity {
  x25519Private: CryptoKey;
  ed25519Private: CryptoKey;
  /** base64url raw public keys (same as in the KeyBundle). */
  x25519Public: string;
  ed25519Public: string;
}

// ---------- wrapping ----------

function aad(x25519: string, ed25519: string): Bytes {
  return concat(AAD_LABEL, fromB64url(x25519), fromB64url(ed25519));
}

async function seal(key: CryptoKey, plain: Uint8Array, additional: Bytes): Promise<string> {
  const iv = randomBytes(IV_BYTES);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: additional }, key, plain as Bytes);
  return toB64url(concat(iv, new Uint8Array(ct)));
}

async function open(key: CryptoKey, blob: string, additional: Bytes): Promise<Bytes> {
  const raw = fromB64url(blob);
  if (raw.length !== IV_BYTES + 2 * PKCS8_BYTES + 16) throw new Error("bad key bundle");
  const iv = raw.slice(0, IV_BYTES);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: additional },
    key,
    raw.slice(IV_BYTES),
  );
  return new Uint8Array(plain);
}

async function toSession(plain: Uint8Array, bundle: Pick<KeyBundle, "x25519" | "ed25519">): Promise<SessionIdentity> {
  if (plain.length !== 2 * PKCS8_BYTES) throw new Error("bad key bundle");
  try {
    const x = await crypto.subtle.importKey("pkcs8", plain.slice(0, PKCS8_BYTES), "X25519", false, ["deriveBits"]);
    const e = await crypto.subtle.importKey("pkcs8", plain.slice(PKCS8_BYTES), "Ed25519", false, ["sign"]);
    return { x25519Private: x, ed25519Private: e, x25519Public: bundle.x25519, ed25519Public: bundle.ed25519 };
  } finally {
    plain.fill(0);
  }
}

async function recoveryWrapKey(recovery: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", recovery as Bytes, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: RECOVERY_INFO },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Makes a fresh identity, wraps it for the password (wrapKey) and for the recovery key. */
export async function createAccountKeys(
  wrapKey: CryptoKey,
): Promise<{ bundle: KeyBundle; recoveryKey: string; identity: SessionIdentity }> {
  const x = (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
  const e = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const x25519 = toB64url(new Uint8Array((await crypto.subtle.exportKey("raw", x.publicKey)) as ArrayBuffer));
  const ed25519 = toB64url(new Uint8Array((await crypto.subtle.exportKey("raw", e.publicKey)) as ArrayBuffer));
  const plain = concat(
    new Uint8Array((await crypto.subtle.exportKey("pkcs8", x.privateKey)) as ArrayBuffer),
    new Uint8Array((await crypto.subtle.exportKey("pkcs8", e.privateKey)) as ArrayBuffer),
  );
  const additional = aad(x25519, ed25519);
  const recovery = await generateRecoveryKey();
  try {
    const wrapped = await seal(wrapKey, plain, additional);
    const recoveryWrapped = await seal(await recoveryWrapKey(recovery.bytes), plain, additional);
    const bundle = { x25519, ed25519, wrapped, recoveryWrapped };
    return { bundle, recoveryKey: recovery.text, identity: await toSession(plain, bundle) };
  } finally {
    plain.fill(0);
    recovery.bytes.fill(0);
  }
}

export async function unwrapIdentity(bundle: KeyBundle, wrapKey: CryptoKey): Promise<SessionIdentity> {
  return toSession(await open(wrapKey, bundle.wrapped, aad(bundle.x25519, bundle.ed25519)), bundle);
}

export async function unwrapWithRecovery(bundle: KeyBundle, recoveryText: string): Promise<SessionIdentity> {
  const bytes = await parseRecoveryKey(recoveryText);
  try {
    const key = await recoveryWrapKey(bytes);
    return toSession(await open(key, bundle.recoveryWrapped, aad(bundle.x25519, bundle.ed25519)), bundle);
  } finally {
    bytes.fill(0);
  }
}

/** Password change: same identity, sealed by the new wrapKey. Returns the new `wrapped`. */
export async function rewrapIdentity(bundle: KeyBundle, oldWrapKey: CryptoKey, newWrapKey: CryptoKey): Promise<string> {
  const additional = aad(bundle.x25519, bundle.ed25519);
  const plain = await open(oldWrapKey, bundle.wrapped, additional);
  try {
    return await seal(newWrapKey, plain, additional);
  } finally {
    plain.fill(0);
  }
}

// ---------- recovery key: 256 random bits, Crockford base32, 4 check characters ----------

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DATA_CHARS = 52; // 260 bits, the last 4 are zero padding
const CHECK_CHARS = 4;
const GROUP = 7;

function encode32(bytes: Uint8Array, chars: number): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out.slice(0, chars);
}

/** First 20 bits of SHA-256(key) as 4 characters: catches a mistyped or mis-copied key before any decrypt. */
async function checkChars(bytes: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Bytes));
  return encode32(h.slice(0, 3), CHECK_CHARS);
}

function group(s: string): string {
  return (s.match(new RegExp(`.{${GROUP}}`, "g")) ?? []).join("-");
}

export async function formatRecoveryKey(bytes: Uint8Array): Promise<string> {
  return group(encode32(bytes, DATA_CHARS) + (await checkChars(bytes)));
}

export async function generateRecoveryKey(): Promise<{ bytes: Bytes; text: string }> {
  const bytes = randomBytes(32);
  return { bytes, text: await formatRecoveryKey(bytes) };
}

/** Throws on any typo (wrong length, bad character, failed check). Forgives case, spaces, dashes, O/I/L look-alikes. */
export async function parseRecoveryKey(text: string): Promise<Bytes> {
  const clean = text.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (clean.length !== DATA_CHARS + CHECK_CHARS) throw new Error("bad recovery key");
  const values = Array.from(clean, (c) => ALPHABET.indexOf(c));
  if (values.includes(-1)) throw new Error("bad recovery key");
  const out = new Uint8Array(32);
  let acc = 0;
  let bits = 0;
  let at = 0;
  for (const v of values.slice(0, DATA_CHARS)) {
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out[at++] = (acc >> (bits - 8)) & 255;
      bits -= 8;
    }
    acc &= (1 << bits) - 1;
  }
  if (acc !== 0) throw new Error("bad recovery key"); // padding bits must be zero
  if ((await formatRecoveryKey(out)).replaceAll("-", "") !== clean) throw new Error("bad recovery key");
  return out;
}

// ---------- safety number ----------

/** 60 digits, 12 groups of 5: SHA-512 over both identities (ed25519 || x25519), sorted so both sides agree. */
export async function safetyNumber(a: PublicKeys, b: PublicKeys): Promise<string> {
  const id = (k: PublicKeys) => {
    const e = fromB64url(k.ed25519);
    const x = fromB64url(k.x25519);
    if (e.length !== PUB_BYTES || x.length !== PUB_BYTES) throw new Error("bad public key");
    return concat(e, x);
  };
  const [first, second] = [id(a), id(b)].sort(compareBytes);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-512", concat(first, second)));
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    let n = 0;
    for (let j = 0; j < 5; j++) n = n * 256 + hash[i * 5 + j];
    groups.push(String(n % 100000).padStart(5, "0"));
  }
  return groups.join(" ");
}
