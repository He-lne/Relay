import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../guildStore", () => ({ withRing: vi.fn() }));
vi.mock("../../../../shared/crypto/blob", () => ({
  decryptBlob: vi.fn(async () => new Uint8Array([1, 2, 3])),
  encryptBlob: vi.fn(),
  blobCipherSize: vi.fn(),
}));

import { clearAttachmentCache, openAttachment } from "../attachments";

const PART = 4 * 1024 * 1024;
const ring = { keyAt: () => new Uint8Array(32) } as never;
const file = { u: "up1", m: "image/png", epoch: 1 };
const ok = (n: number) => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(n) });
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  let n = 0;
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => `blob:${++n}`), revokeObjectURL: vi.fn() });
  clearAttachmentCache();
});

describe("attachment cache", () => {
  it("revokes every blob URL when cleared, and fetches again afterwards", async () => {
    fetchMock.mockResolvedValue(ok(10));
    const a = await openAttachment("g", "c", ring, file);
    expect(await openAttachment("g", "c", ring, file)).toBe(a);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    clearAttachmentCache();
    await Promise.resolve();
    await Promise.resolve();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(a);
    expect(await openAttachment("g", "c", ring, file)).not.toBe(a);
  });

  it("a network failure on a later part is an error, not a silently truncated file", async () => {
    fetchMock.mockResolvedValueOnce(ok(PART)).mockRejectedValueOnce(new TypeError("network down"));
    await expect(openAttachment("g", "c", ring, file)).rejects.toThrow("network down");
  });

  it("a part the server never reserved (404) simply ends the file", async () => {
    fetchMock.mockResolvedValueOnce(ok(PART)).mockResolvedValueOnce({ ok: false, status: 404 });
    await expect(openAttachment("g", "c", ring, file)).resolves.toMatch(/^blob:/);
  });
});
