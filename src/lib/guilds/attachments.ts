/**
 * Images, GIFs and stickers in servers. The file is sealed on the device with the channel key before it leaves, the
 * server keeps ciphertext in 4 MB parts, and readers unseal it with the key of the message's epoch.
 */
import { blobCipherSize, decryptBlob, encryptBlob } from "../../../shared/crypto/blob";
import { request } from "../api";
import { withRing } from "./guildStore";
import type { Keyring } from "./keyring";
import { clearAttachmentCache, pictureCache } from "./pictureCache";

const PART = 4 * 1024 * 1024;
const m = (id: string) => `/api/guilds/${id}/media`;
const guildApi = {
  mediaReserve: (id: string, size: number, chunks: number) =>
    request<{ uploadId: string }>(m(id), { method: "POST", body: { size, chunks } }).then((r) => r.uploadId),
  mediaPut: (id: string, uploadId: string, part: number, data: Blob) =>
    request<{ ok: true }>(`${m(id)}/${uploadId}/${part}`, { method: "PUT", raw: data }),
  mediaComplete: (id: string, uploadId: string) =>
    request<{ ok: true }>(`${m(id)}/${uploadId}/complete`, { method: "POST" }),
  mediaDelete: (id: string, uploadId: string) => request<{ ok: true }>(`${m(id)}/${uploadId}`, { method: "DELETE" }),
  mediaGet: async (id: string, uploadId: string, part: number): Promise<Uint8Array> => {
    const res = await fetch(`${m(id)}/${uploadId}/${part}`, { credentials: "same-origin" });
    if (!res.ok) throw Object.assign(new Error("Could not load the file."), { status: res.status });
    return new Uint8Array(await res.arrayBuffer());
  },
};
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const ATTACH_MIMES = ["image/gif", "image/png", "image/jpeg", "image/webp"];

export interface Prepared {
  bytes: Uint8Array;
  mime: string;
  w: number;
  h: number;
  name: string;
}

/** Reads an image, shrinking big photos (not GIFs: re-encoding would stop them moving). */
export async function prepareImage(file: Blob & { name?: string }, maxSide = 1600): Promise<Prepared> {
  if (!ATTACH_MIMES.includes(file.type)) throw new Error("Choose a PNG, JPEG, WebP or GIF picture.");
  const bmp = await createImageBitmap(file);
  const { width, height } = bmp;
  const name = (file.name ?? "").slice(0, 80);
  try {
    if (file.type === "image/gif" || Math.max(width, height) <= maxSide) {
      if (file.size > MAX_FILE_BYTES) throw new Error("That picture is bigger than 8 MB.");
      return { bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type, w: width, h: height, name };
    }
    const k = maxSide / Math.max(width, height);
    const w = Math.max(1, Math.round(width * k));
    const h = Math.max(1, Math.round(height * k));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, w, h);
    const out = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/webp", 0.86));
    if (!out) throw new Error("Could not read that picture.");
    return { bytes: new Uint8Array(await out.arrayBuffer()), mime: "image/webp", w, h, name };
  } finally {
    bmp.close();
  }
}

/** Seals and uploads. Returns what the message needs to point at the file. */
export async function uploadSealed(
  guildId: string,
  channelId: string,
  ring: Keyring,
  p: Pick<Prepared, "bytes">,
): Promise<{ uploadId: string; epoch: number }> {
  if (p.bytes.length > MAX_FILE_BYTES) throw new Error("That file is bigger than 8 MB.");
  const { epoch, key } = ring.currentKey(channelId);
  const size = blobCipherSize(p.bytes.length);
  const chunks = Math.ceil(size / PART);
  const uploadId = await guildApi.mediaReserve(guildId, size, chunks);
  try {
    const sealed = await encryptBlob(key, p.bytes, { guildId, channelId, epoch, uploadId });
    for (let i = 0; i < chunks; i++) {
      await guildApi.mediaPut(guildId, uploadId, i, new Blob([sealed.slice(i * PART, (i + 1) * PART)]));
    }
    await guildApi.mediaComplete(guildId, uploadId);
  } catch (e) {
    void guildApi.mediaDelete(guildId, uploadId).catch(() => undefined);
    throw e;
  }
  return { uploadId, epoch };
}

const cache = pictureCache;
export { clearAttachmentCache };

/** A blob: URL for an attachment (cached for the session), or rejects when this person lacks the key. */
export function openAttachment(
  guildId: string,
  channelId: string,
  ring: Keyring,
  f: { u: string; m: string; epoch: number; size?: number },
): Promise<string> {
  const id = `${guildId}/${f.u}`;
  const hit = cache.get(id);
  if (hit) return hit;
  const p = (async () => {
    const key = ring.keyAt(channelId, f.epoch);
    if (!key) throw new Error("No key for this file.");
    const first = await guildApi.mediaGet(guildId, f.u, 0);
    const parts = [first];
    // Parts beyond the first exist only for files over 4 MB; the server rejects part numbers it never reserved.
    if (first.length >= PART) {
      for (let i = 1; i < 3; i++) {
        try {
          parts.push(await guildApi.mediaGet(guildId, f.u, i));
        } catch (e) {
          // Only "no such part" ends the file; a network failure must not become a truncated picture.
          if ((e as { status?: number }).status === 404) break;
          throw e;
        }
      }
    }
    const sealed = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
    let at = 0;
    for (const x of parts) {
      sealed.set(x, at);
      at += x.length;
    }
    const plain = await decryptBlob(key, sealed, { guildId, channelId, epoch: f.epoch, uploadId: f.u });
    return URL.createObjectURL(new Blob([plain], { type: f.m }));
  })();
  cache.set(id, p);
  p.catch(() => cache.delete(id));
  return p;
}

export const uploadPicture = (channelId: string, p: Prepared) =>
  withRing((guildId, ring) => uploadSealed(guildId, channelId, ring, p));
export const loadPicture = (channelId: string, f: { u: string; m: string; epoch: number }) =>
  withRing((guildId, ring) => openAttachment(guildId, channelId, ring, f));
