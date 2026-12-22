import { describe, expect, it } from "vitest";
import { bannerStyle, cleanBanner, parseBanner } from "../banner";

describe("profile banners", () => {
  it("accepts solid, preset and two-colour forms", () => {
    expect(parseBanner("#AABBCC")).toEqual({ kind: "solid", color: "#aabbcc" });
    expect(parseBanner("live:aurora")).toMatchObject({ kind: "live", motion: "flow" });
    expect(parseBanner("live:sunset:shimmer")).toMatchObject({ kind: "live", motion: "shimmer" });
    expect(parseBanner("live:#112233:#abc:pulse")).toEqual({
      kind: "live",
      colors: ["#112233", "#abc"],
      motion: "pulse",
    });
    expect(cleanBanner("LIVE:Aurora")).toBe("live:aurora");
  });
  it("refuses anything that could carry CSS or odd shapes", () => {
    for (const bad of [
      "red",
      "live:",
      "live:nope",
      "live:aurora:spin",
      "live:aurora:flow:x",
      "live:#112233",
      "live:#112233:url(x)",
      "live:#112233:#445566:flow:extra",
      "live:constructor",
      "live:__proto__",
      "#12345",
      "javascript:alert(1)",
      "#fff;background:url(//evil)",
      "x".repeat(60),
    ])
      expect(parseBanner(bad), bad).toBeNull();
    expect(parseBanner(null)).toBeNull();
  });
  it("only ever produces a gradient of validated colours", () => {
    const css = bannerStyle(parseBanner("live:#112233:#445566:still")!);
    expect(css.background).toBe("linear-gradient(120deg, #112233, #445566, #112233)");
    expect(css.className).toBe("");
    expect(bannerStyle(parseBanner("live:ocean")!).className).toContain("banner-flow");
  });
});
