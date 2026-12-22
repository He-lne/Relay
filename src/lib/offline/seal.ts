/**
 * Sealing for the offline caches (docs/PHASE9_PLAN.md 9.2). When an app passcode is set, cached rows are encrypted with
 * an AES-GCM key derived from the PIN (PBKDF2-SHA256, 600k rounds, a per-device salt that is not the passcode's). Every
 * sealed row is bound to its own row key as AES-GCM additional data, so a row cannot be swapped into another slot or
 * replayed under another key. The key lives in memory only while the app is unlocked. A 4 to 8 digit PIN can be
 * brute-forced offline whatever the iteration count (10^4 to 10^8 guesses): this deters casual access, not a forensic
 * attacker, and the settings text says so (docs/SECURITY_NOTES.md).
 */
import { setDraftsSealed } from "../guilds/guildDraftsStore";

const SALT_KEY = "relay:seal:salt";
export const SEAL_ITERATIONS = 600_000;
let key: CryptoKey | null = null;

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) as Uint8Array<ArrayBuffer>;

function salt(): Uint8Array<ArrayBuffer> {
  let s = localStorage.getItem(SALT_KEY);
  if (!s) {
    s = b64(crypto.getRandomValues(new Uint8Array(16)));
    localStorage.setItem(SALT_KEY, s);
  }
  return unb64(s);
}

export async function deriveSealKey(pin: string, saltBytes: Uint8Array<ArrayBuffer> = salt()): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations: SEAL_ITERATIONS },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Called right after the right PIN was typed (unlock, or setting a passcode). */
export async function setSealFromPin(pin: string): Promise<void> {
  key = await deriveSealKey(pin);
  setDraftsSealed(true);
}
/** Installs a key derived earlier, so the slow derivation can run alongside the PIN check instead of after it. */
export const installSealKey = (k: CryptoKey): void => {
  key = k;
  setDraftsSealed(true);
};
export const currentSealKey = (): CryptoKey | null => key;
/** Called when the app locks: the cache becomes unreadable until the next unlock. */
export const dropSealKey = (): void => {
  key = null;
  setDraftsSealed(false);
};

export interface Sealed {
  iv: string;
  ct: string;
}

const aadBytes = (aad: string) => new TextEncoder().encode(aad);

/** `aad` ties the ciphertext to where it is stored (its row key): opened anywhere else, it fails. */
export async function sealJson(k: CryptoKey, value: unknown, aad = ""): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aadBytes(aad) },
      k,
      new TextEncoder().encode(JSON.stringify(value)),
    ),
  );
  return { iv: b64(iv), ct: b64(ct) };
}

export async function openJson<T>(k: CryptoKey, s: Sealed, aad = ""): Promise<T | null> {
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(s.iv), additionalData: aadBytes(aad) },
      k,
      unb64(s.ct),
    );
    return JSON.parse(new TextDecoder().decode(pt)) as T;
  } catch {
    return null;
  }
}
