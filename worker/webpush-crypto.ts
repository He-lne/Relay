import { PUSH_PAD, paddedLength } from "../shared/push";

/**
 * RFC 8291 Web Push message encryption (content coding aes128gcm, RFC 8188), one record, WebCrypto only.
 * The record is padded with zeros after the 0x02 delimiter to a multiple of `pad` bytes.
 */

const enc = new TextEncoder();

export const b64u = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const fromB64u = (s: string): Uint8Array => {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

export interface EncryptInput {
  plaintext: Uint8Array;
  /** The subscription's `keys.p256dh` (65 bytes, uncompressed P-256 point). */
  uaPublic: Uint8Array;
  /** The subscription's `keys.auth` (16 bytes). */
  authSecret: Uint8Array;
  /** Test hooks only: a fixed ephemeral key pair and salt. Production leaves them out. */
  asKeys?: { publicRaw: Uint8Array; privateKey: CryptoKey };
  salt?: Uint8Array;
  /** Pad the record to a multiple of this many bytes (default 128; 1 = no padding). */
  pad?: number;
}

const RECORD_SIZE = 4096;

export async function encryptPush(input: EncryptInput): Promise<Uint8Array> {
  const { plaintext, uaPublic, authSecret } = input;
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error("bad p256dh");
  if (authSecret.length !== 16) throw new Error("bad auth");
  const pad = input.pad ?? PUSH_PAD;
  const total = paddedLength(plaintext.length, pad);
  if (total > RECORD_SIZE - 16) throw new Error("payload too large");

  let asPublic: Uint8Array;
  let asPrivate: CryptoKey;
  if (input.asKeys) {
    asPublic = input.asKeys.publicRaw;
    asPrivate = input.asKeys.privateKey;
  } else {
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
      "deriveBits",
    ])) as CryptoKeyPair;
    asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
    asPrivate = pair.privateKey;
  }
  const salt = input.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = await crypto.subtle.deriveBits(
    { name: "ECDH", public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
    asPrivate,
    256,
  );

  // IKM = HKDF(salt = auth_secret, ikm = ecdh, info = "WebPush: info" 0x00 ua_public as_public, 32)
  const keyInfo = concat(enc.encode("WebPush: info\0"), uaPublic, asPublic);
  const ecdhKey = await crypto.subtle.importKey("raw", ecdh, "HKDF", false, ["deriveBits"]);
  const ikm = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: authSecret, info: keyInfo },
    ecdhKey,
    256,
  );
  const ikmKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const cekBits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info: enc.encode("Content-Encoding: aes128gcm\0") },
    ikmKey,
    128,
  );
  const nonce = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info: enc.encode("Content-Encoding: nonce\0") },
      ikmKey,
      96,
    ),
  );
  const cek = await crypto.subtle.importKey("raw", cekBits, "AES-GCM", false, ["encrypt"]);

  const record = new Uint8Array(total); // zeros are the padding
  record.set(plaintext);
  record[plaintext.length] = 2; // last-record delimiter
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, cek, record));

  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE, false);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, cipher);
}
