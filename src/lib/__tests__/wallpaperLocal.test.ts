import { beforeEach, describe, expect, it } from "vitest";
import { applyWall, DEFAULT_WALL, DIM_MIN, readWall, saveWall } from "../wallpaperLocal";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-wall");
  document.documentElement.removeAttribute("style");
});

describe("local wallpaper", () => {
  it("falls back to nothing for junk and clamps the readability layer", () => {
    expect(readWall()).toEqual(DEFAULT_WALL);
    localStorage.setItem("relay.wallpaper.local", "{not json");
    expect(readWall()).toEqual(DEFAULT_WALL);
    localStorage.setItem(
      "relay.wallpaper.local",
      JSON.stringify({ mode: "live", live: "constructor", dim: 0, blur: 999 }),
    );
    expect(readWall()).toMatchObject({ mode: "live", live: "aurora", dim: DIM_MIN, blur: 24 });
  });
  it("puts a live wallpaper on the page and takes it off again", async () => {
    const w = { ...DEFAULT_WALL, mode: "live" as const, live: "ocean", dim: 70 };
    saveWall(w);
    await applyWall(w);
    expect(document.documentElement.dataset.wall).toBe("live");
    expect(document.documentElement.style.getPropertyValue("--wall-bg")).toContain("linear-gradient");
    expect(document.documentElement.style.getPropertyValue("--wall-dim")).toBe("70%");
    await applyWall({ ...w, mode: "off" });
    expect(document.documentElement.dataset.wall).toBeUndefined();
  });
});
