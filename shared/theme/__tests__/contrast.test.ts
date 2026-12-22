import { describe, expect, it } from "vitest";
import {
  checkContrast,
  contrastRatio,
  luminance,
  mixHex,
  normalizeHex,
  readableOn,
  type ThemeColors,
} from "../contrast";

const GOOD: ThemeColors = {
  accent: "#4f46e5",
  accent2: "#0ea5e9",
  bg: "#f4f4f5",
  surface: "#ffffff",
  text: "#18181b",
  muted: "#52525b",
  link: "#1d4ed8",
  danger: "#b91c1c",
  mention: "#fcd34d",
};

describe("WCAG maths", () => {
  it("matches the published reference values", () => {
    expect(luminance("#000000")).toBe(0);
    expect(luminance("#ffffff")).toBeCloseTo(1, 5);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
    // #767676 on white is the classic AA threshold colour: 4.54:1
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
    expect(contrastRatio("#777777", "#ffffff")).toBeLessThan(4.5);
  });
  it("is symmetric and expands short hex", () => {
    expect(contrastRatio("#fff", "#000")).toBe(contrastRatio("#000000", "#ffffff"));
    expect(normalizeHex("#ABC")).toBe("#aabbcc");
    expect(normalizeHex("abc")).toBeNull();
    expect(normalizeHex("#abcd")).toBeNull();
    expect(normalizeHex("#12345g")).toBeNull();
  });
  it("mixes colours", () => {
    expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mixHex("#123456", "#abcdef", 0)).toBe("#123456");
  });
  it("readableOn pulls a colour toward the target until it is readable", () => {
    const out = readableOn("#ffff00", "#ffffff", "#000000");
    expect(contrastRatio(out, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("checkContrast thresholds", () => {
  it("passes a readable theme with no warnings", () => {
    const r = checkContrast(GOOD);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
  it("refuses text on background below 3:1", () => {
    const r = checkContrast({ ...GOOD, text: "#e5e5e5" });
    expect(r.errors.some((i) => i.fg === "text" && i.bg === "bg")).toBe(true);
  });
  it("refuses every text token below 3:1, not just text/background", () => {
    for (const token of ["muted", "link", "danger", "accent"] as const) {
      const r = checkContrast({ ...GOOD, [token]: "#f0f0f0" });
      expect(
        r.errors.some((i) => i.fg === token),
        token,
      ).toBe(true);
    }
  });
  it("refuses mention text that disappears into the highlight", () => {
    const r = checkContrast({ ...GOOD, text: "#fcd34d", bg: "#fcd34d", surface: "#fcd34d" });
    expect(r.errors.length).toBeGreaterThan(0);
  });
  it("only warns between 3:1 and 4.5:1", () => {
    const r = checkContrast({ ...GOOD, muted: "#8a8a93" }); // about 3.2:1 on the page
    expect(r.errors.filter((i) => i.fg === "muted")).toEqual([]);
    expect(r.warnings.some((i) => i.fg === "muted")).toBe(true);
  });
});
