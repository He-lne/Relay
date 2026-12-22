import { concat, randomBytes, type Bytes } from "./bytes";

const enc = new TextEncoder();
const aesKey = (raw: Uint8Array, use: "encrypt" | "decrypt") =>
  crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, [use]);

// ---------- Attachments (images, GIFs, stickers) ----------

export interface BlobContext {
  guildId: string;
  channelId: string;
  epoch: number;
  uploadId: string;
}
const blobAad = (c: BlobContext) => enc.encode(`relay/blob/v1|${c.guildId}|${c.channelId}|${c.epoch}|${c.uploadId}`);

/** The size of `encryptBlob`'s output for an input of `n` bytes: 12-byte nonce + data + 16-byte tag. */
export const blobCipherSize = (n: number) => n + 28;

/** `nonce | AES-256-GCM(bytes)` bound to the upload and channel position, so a file cannot be replayed elsewhere. */
export async function encryptBlob(epochKey: Uint8Array, bytes: Uint8Array, ctx: BlobContext): Promise<Bytes> {
  const nonce = randomBytes(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: blobAad(ctx) },
      await aesKey(epochKey, "encrypt"),
      bytes as BufferSource,
    ),
  );
  return concat(nonce, ct);
}

export async function decryptBlob(epochKey: Uint8Array, wire: Uint8Array, ctx: BlobContext): Promise<Bytes> {
  if (wire.length < 28) throw new Error("bad file");
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: wire.slice(0, 12), additionalData: blobAad(ctx) },
      await aesKey(epochKey, "decrypt"),
      wire.slice(12),
    ),
  ) as Bytes;
}
