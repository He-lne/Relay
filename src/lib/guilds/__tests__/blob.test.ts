import { describe, expect, it } from "vitest";
import { blobCipherSize, decryptBlob, encryptBlob } from "../../../../shared/crypto/blob";

const key = crypto.getRandomValues(new Uint8Array(32));
const ctx = { guildId: "g", channelId: "c", epoch: 1, uploadId: "u" };

describe("attachment sealing", () => {
  it("round-trips, has the size the server reserves, and binds the upload", async () => {
    const data = crypto.getRandomValues(new Uint8Array(5000));
    const sealed = await encryptBlob(key, data, ctx);
    expect(sealed.length).toBe(blobCipherSize(5000));
    expect(await decryptBlob(key, sealed, ctx)).toEqual(data);
    await expect(decryptBlob(key, sealed, { ...ctx, uploadId: "other" })).rejects.toThrow();
    await expect(decryptBlob(key, sealed, { ...ctx, epoch: 2 })).rejects.toThrow();
    sealed[40] ^= 1;
    await expect(decryptBlob(key, sealed, ctx)).rejects.toThrow();
  });
});
