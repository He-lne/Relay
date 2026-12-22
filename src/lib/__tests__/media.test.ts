import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareAvatar, prepareImage } from "../media";

/** Fakes just enough of the browser image pipeline to observe what gets re-encoded. */
function stubBrowser(width: number, height: number, outBytes = 1000) {
  const bitmap = { width, height, close: vi.fn() };
  const createImageBitmap = vi.fn().mockResolvedValue(bitmap);
  vi.stubGlobal("createImageBitmap", createImageBitmap);
  const canvases: { width: number; height: number; drawImage: ReturnType<typeof vi.fn> }[] = [];
  const realCreate = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    if (tag !== "canvas") return realCreate(tag);
    const canvas = {
      width: 0,
      height: 0,
      drawImage: vi.fn(),
      getContext() {
        return { imageSmoothingQuality: "low", drawImage: canvas.drawImage };
      },
      toBlob(cb: (b: Blob | null) => void, type: string) {
        cb(new Blob([new Uint8Array(outBytes)], { type }));
      },
    };
    canvases.push(canvas);
    return canvas as unknown as HTMLCanvasElement;
  }) as typeof document.createElement);
  return { bitmap, createImageBitmap, canvases };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(["image/jpeg", "image/png", "image/webp"])("prepareImage (%s)", (type) => {
  it("re-encodes through a canvas (dropping EXIF/GPS) and applies the photo's orientation", async () => {
    const { createImageBitmap, canvases, bitmap } = stubBrowser(4000, 3000);
    const original = new File([new Uint8Array(5000).fill(1)], "photo", { type });
    const out = await prepareImage(original);
    expect(createImageBitmap).toHaveBeenCalledWith(original, { imageOrientation: "from-image" });
    expect(out.blob).not.toBe(original);
    expect(out.blob.type).toBe("image/webp");
    expect(out.blob.size).toBe(1000);
    expect(canvases).toHaveLength(1);
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(2048);
    expect(bitmap.close).toHaveBeenCalled();
  });
});

describe("prepareImage edge cases", () => {
  it("refuses files that aren't images", async () => {
    stubBrowser(10, 10);
    await expect(prepareImage(new File(["x"], "a.txt", { type: "text/plain" }))).rejects.toThrow("isn't an image");
  });

  it("reports unreadable images", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("bad")));
    await expect(prepareImage(new File(["x"], "a.png", { type: "image/png" }))).rejects.toThrow("Couldn't read");
  });

  it("shrinks until the result is small enough, then gives up", async () => {
    const { canvases } = stubBrowser(4000, 4000, 5_000_000);
    await expect(prepareImage(new File(["x"], "big.png", { type: "image/png" }))).rejects.toThrow("too large");
    expect(canvases.length).toBe(5);
  });
});

describe("prepareAvatar", () => {
  it("crops to a centered square and re-encodes", async () => {
    const { canvases } = stubBrowser(800, 400);
    const blob = await prepareAvatar(new File(["x"], "me.jpg", { type: "image/jpeg" }));
    expect(blob.type).toBe("image/webp");
    expect(canvases[0].drawImage).toHaveBeenCalledWith(expect.anything(), 200, 0, 400, 400, 0, 0, 256, 256);
  });
});
