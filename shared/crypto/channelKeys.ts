import { concat, fromB64url, randomBytes, toB64url, type Bytes } from "./bytes";

/**
 * Channel keys (end-to-end encryption for servers).
 *
 * A channel has numbered epochs; each epoch has one random 256-bit key. The key is sealed to every member's
 * X25519 identity key (ephemeral ECDH, HKDF, AES-256-GCM). Messages are AES-256-GCM under the epoch key with the
 * channel position bound in the AAD. Identity keys are X25519 already (see keys.ts), so there is no P-256 path.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();
const SEAL_VERSION = 1;
const SEAL_SALT = enc.encode("relay/epochkey/v1");
/** Keeps the wire form (nonce.ciphertext in base64url) well inside the server's 32,000 character limit. */
const MAX_PLAINTEXT_BYTES = 16_000;

export interface SealContext {
  guildId: string;
  channelId: string;
  epoch: number;
  recipientId: string;
  /** The recipient's raw X25519 public key, as the sender pinned it (never taken unseen from the server). */
  recipientPub: Uint8Array;
}

export interface MessageContext {
  guildId: string;
  channelId: string;
  epoch: number;
  authorId: string;
  /** "text", "edit", ... so a ciphertext cannot be replayed as another kind. */
  kind: string;
  /** Client-generated message UUID, stored next to the message. */
  clientId: string;
}

/** The worker and DOM typings disagree on the name of the `public` field, so the algorithm is built once, here. */
const x25519 = (peer: CryptoKey) =>
  ({ name: "X25519", public: peer }) as unknown as Parameters<SubtleCrypto["deriveBits"]>[0];

export const newEpochKey = (): Bytes => randomBytes(32);

const sealAad = (c: SealContext) =>
  enc.encode(`relay/seal/v1|${c.guildId}|${c.channelId}|${c.epoch}|${c.recipientId}|${toB64url(c.recipientPub)}`);
const msgAad = (c: MessageContext) =>
  enc.encode(`relay/msg/v1|${c.guildId}|${c.channelId}|${c.epoch}|${c.authorId}|${c.kind}|${c.clientId}`);

const aesKey = (raw: Uint8Array, use: "encrypt" | "decrypt") =>
  crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, [use]);

async function sealKek(shared: ArrayBuffer, ephPub: Uint8Array, recipientPub: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: SEAL_SALT,
      info: concat(new Uint8Array([SEAL_VERSION]), ephPub, recipientPub),
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Seals an epoch key to one member. Output: base64url of version | ephemeral public key | nonce | ciphertext. */
export async function sealEpochKey(epochKey: Uint8Array, ctx: SealContext): Promise<string> {
  const eph = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  const ephPub = new Uint8Array((await crypto.subtle.exportKey("raw", eph.publicKey)) as ArrayBuffer);
  const peer = await crypto.subtle.importKey("raw", ctx.recipientPub as BufferSource, { name: "X25519" }, false, []);
  const shared = await crypto.subtle.deriveBits(x25519(peer), eph.privateKey, 256);
  const kek = await sealKek(shared, ephPub, ctx.recipientPub);
  const nonce = randomBytes(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: sealAad(ctx) },
      kek,
      epochKey as BufferSource,
    ),
  );
  return toB64url(concat(new Uint8Array([SEAL_VERSION]), ephPub, nonce, ct));
}

/** Opens a sealed epoch key with the member's private X25519 key. Throws if anything about the context differs. */
export async function openEpochKey(sealed: string, ctx: SealContext, privateKey: CryptoKey): Promise<Bytes> {
  const raw = fromB64url(sealed);
  if (raw.length < 1 + 32 + 12 + 16 || raw[0] !== SEAL_VERSION) throw new Error("bad sealed key");
  const ephPub = raw.slice(1, 33);
  const nonce = raw.slice(33, 45);
  const ct = raw.slice(45);
  const peer = await crypto.subtle.importKey("raw", ephPub, { name: "X25519" }, false, []);
  const shared = await crypto.subtle.deriveBits(x25519(peer), privateKey, 256);
  const kek = await sealKek(shared, ephPub, ctx.recipientPub);
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: sealAad(ctx) }, kek, ct),
  ) as Bytes;
}

/** `e2e1.<nonce>.<ciphertext>`: the format the server's E2E_RE accepts. A 12-byte nonce is exactly 16 characters. */
export async function encryptMessage(epochKey: Uint8Array, text: string, ctx: MessageContext): Promise<string> {
  const plain = enc.encode(text);
  if (plain.length > MAX_PLAINTEXT_BYTES) throw new Error("Message is too long.");
  const nonce = randomBytes(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: msgAad(ctx) },
      await aesKey(epochKey, "encrypt"),
      plain,
    ),
  );
  return `e2e1.${toB64url(nonce)}.${toB64url(ct)}`;
}

export async function decryptMessage(epochKey: Uint8Array, wire: string, ctx: MessageContext): Promise<string> {
  const [tag, n, c, extra] = wire.split(".");
  if (tag !== "e2e1" || !n || !c || extra !== undefined) throw new Error("bad message");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64url(n), additionalData: msgAad(ctx) },
    await aesKey(epochKey, "decrypt"),
    fromB64url(c),
  );
  return dec.decode(plain);
}

// ---------- Seal signatures ----------

/** What an uploader signs: the whole seal and where it belongs. Verified by the server and again by every reader. */
const sealSigInput = (c: { guildId: string; channelId: string; epoch: number; recipientId: string; sealed: string }) =>
  enc.encode(`relay/sealsig/v1|${c.guildId}|${c.channelId}|${c.epoch}|${c.recipientId}|${c.sealed}`);

export async function signSeal(privateKey: CryptoKey, c: Parameters<typeof sealSigInput>[0]): Promise<string> {
  return toB64url(new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, sealSigInput(c))));
}

export async function verifySeal(
  uploaderPub: Uint8Array,
  sig: string,
  c: Parameters<typeof sealSigInput>[0],
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", uploaderPub as BufferSource, "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, fromB64url(sig), sealSigInput(c));
  } catch {
    return false;
  }
}

// ---------- Key check (Phase 8c) ----------

/**
 * Public check value of an epoch key: HMAC-SHA-256(key, "relay-keycheck" | channelId | epoch), base64url (43 chars).
 * The server stores it per epoch; a recipient recomputes it after opening a seal. A mismatch means a poisoned seal.
 * It reveals nothing about the key, and it is public, so it detects garbage but does not authenticate the uploader.
 */
export async function keyCheck(epochKey: Uint8Array, channelId: string, epoch: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", epochKey as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return toB64url(
    new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`relay-keycheck|${channelId}|${epoch}`))),
  );
}
