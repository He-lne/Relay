import { describe, expect, it } from "vitest";
import { imageDimensions, mediaHeaders, readUpload } from "../media";

const u16be = (n: number) => [(n >> 8) & 255, n & 255];
const u32be = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const u16le = (n: number) => [n & 255, (n >> 8) & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

const png = (w: number, h: number) =>
  new Uint8Array([
    0x89,
    ...ascii("PNG"),
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...u32be(13),
    ...ascii("IHDR"),
    ...u32be(w),
    ...u32be(h),
    8,
    6,
    0,
    0,
    0,
  ]);
const gif = (w: number, h: number) => new Uint8Array([...ascii("GIF89a"), ...u16le(w), ...u16le(h), 0, 0, 0]);
const jpeg = (w: number, h: number) =>
  new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe0,
    ...u16be(4),
    0,
    0,
    0xff,
    0xc0,
    ...u16be(11),
    8,
    ...u16be(h),
    ...u16be(w),
    3,
    0,
    0,
    0,
  ]);
const webpLossy = (w: number, h: number) =>
  new Uint8Array([
    ...ascii("RIFF"),
    0,
    0,
    0,
    0,
    ...ascii("WEBP"),
    ...ascii("VP8 "),
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0x9d,
    0x01,
    0x2a,
    ...u16le(w),
    ...u16le(h),
    0,
    0,
    0,
    0,
  ]);
const webpLossless = (w: number, h: number) => {
  const bits = (w - 1) | ((h - 1) << 14);
  return new Uint8Array([
    ...ascii("RIFF"),
    0,
    0,
    0,
    0,
    ...ascii("WEBP"),
    ...ascii("VP8L"),
    0,
    0,
    0,
    0,
    0x2f,
    bits & 255,
    (bits >> 8) & 255,
    (bits >> 16) & 255,
    (bits >> 24) & 255,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);
};
const webpExtended = (w: number, h: number) =>
  new Uint8Array([
    ...ascii("RIFF"),
    0,
    0,
    0,
    0,
    ...ascii("WEBP"),
    ...ascii("VP8X"),
    10,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    (w - 1) & 255,
    ((w - 1) >> 8) & 255,
    ((w - 1) >> 16) & 255,
    (h - 1) & 255,
    ((h - 1) >> 8) & 255,
    ((h - 1) >> 16) & 255,
  ]);

const upload = (bytes: Uint8Array, kind: "image" | "file" = "image") =>
  readUpload(new Request("https://x.test/", { method: "POST", body: bytes }), kind, 10_000_000);

describe("imageDimensions", () => {
  it.each([
    ["png", png(640, 480)],
    ["gif", gif(640, 480)],
    ["jpeg", jpeg(640, 480)],
    ["webp lossy", webpLossy(640, 480)],
    ["webp lossless", webpLossless(640, 480)],
    ["webp extended", webpExtended(640, 480)],
  ])("reads %s", (_name, bytes) => {
    expect(imageDimensions(bytes)).toEqual({ width: 640, height: 480 });
  });

  it("returns null for truncated or unknown data", () => {
    expect(imageDimensions(new Uint8Array([0x89, 0x50]))).toBeNull();
    expect(imageDimensions(new Uint8Array(40))).toBeNull();
    expect(imageDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0]))).toBeNull();
  });
});

describe("image upload limits", () => {
  it("accepts a normal photo", async () => {
    expect((await upload(png(4000, 3000))).mime).toBe("image/png");
  });

  it.each([
    ["png too wide", png(8193, 100)],
    ["jpeg too tall", jpeg(100, 9000)],
    ["gif too wide", gif(9000, 10)],
    ["webp too wide", webpLossless(10000, 10)],
    ["decompression bomb (> 40 MP)", png(8000, 6000)],
    ["jpeg bomb", jpeg(8192, 8192)],
  ])("rejects %s", async (_n, bytes) => {
    await expect(upload(bytes)).rejects.toMatchObject({ status: 413 });
  });

  it("rejects zero-sized images", async () => {
    await expect(upload(png(0, 0))).rejects.toMatchObject({ status: 415 });
  });

  it("rejects an image whose header can't be read", async () => {
    await expect(upload(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0, 0]))).rejects.toMatchObject({
      status: 415,
    });
  });

  it("does not size-check plain files", async () => {
    expect((await upload(png(9000, 9000), "file")).mime).toBe("application/octet-stream");
  });
});

describe("mediaHeaders", () => {
  it.each(["image/png", "image/jpeg", "image/webp", "image/gif", "audio/webm", "video/mp4"])(
    "%s may show inline",
    (mime) => {
      const h = mediaHeaders(mime, "immutable");
      expect(h["Content-Disposition"]).toBe("inline");
      expect(h["Content-Security-Policy"]).toContain("sandbox");
      expect(h["X-Content-Type-Options"]).toBe("nosniff");
    },
  );

  it.each(["application/octet-stream", "text/html", "image/svg+xml", "application/pdf", "text/plain"])(
    "%s is always a download",
    (mime) => {
      const h = mediaHeaders(mime, "no-store");
      expect(h["Content-Disposition"]).toMatch(/^attachment/);
      expect(h["Content-Security-Policy"]).toBe("sandbox");
    },
  );

  it("downloads keep a safe file name", () => {
    const h = mediaHeaders("application/octet-stream", "no-store", 'a"b\r\n.pdf');
    expect(h["Content-Disposition"]).not.toMatch(/[\r\n]/);
    expect(h["Content-Disposition"]).toMatch(/^attachment; filename="/);
  });
});
