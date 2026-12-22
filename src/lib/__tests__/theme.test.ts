// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../../shared/types";
import { parseTheme, serializeTheme } from "../../../shared/theme/schema";
import { getTimeZone, setRegion } from "../format";
import { appearanceReady, applyAppearance } from "../theme";
import { EXTRA_DEFAULTS, type Extras } from "../themeExtras";
import { REGISTRY } from "../../../shared/settings";
import { intlLocale } from "../../i18n/core";

const root = document.documentElement;
const apply = async (extras: Extras = {}, settings = DEFAULT_SETTINGS) => {
  applyAppearance(settings, false, extras);
  await appearanceReady(); // the theme parser and the settings store are lazy chunks
};
const css = (name: string) => root.style.getPropertyValue(name);

const theme = (over: Record<string, unknown> = {}) =>
  serializeTheme(
    parseTheme({
      name: "T",
      base: "dark",
      radius: 6,
      colors: {
        accent: "#ff0066",
        accent2: "#00ccff",
        bg: "#101014",
        surface: "#1c1c22",
        text: "#f2f2f2",
        muted: "#b0b0b8",
        link: "#7fb2ff",
        danger: "#ff7a7a",
        mention: "#665500",
      },
      ...over,
    })!,
  );

beforeAll(async () => {
  await apply({});
});

beforeEach(async () => {
  localStorage.clear();
  root.removeAttribute("style");
  for (const a of [...root.attributes])
    if (a.name.startsWith("data-") && a.name !== "data-theme") root.removeAttribute(a.name);
  await apply({}); // reset to defaults
});

describe("applyAppearance with the Phase 7 settings", () => {
  it("keeps its copy of the defaults equal to the registry's", async () => {
    for (const [k, v] of Object.entries(EXTRA_DEFAULTS))
      expect(REGISTRY.find((d) => d.key === k)?.default, k).toEqual(v);
  });

  it("fontSizeChat, lineHeight, letterSpacing, emojiSize, sidebarWidth set their variables", async () => {
    await apply({ fontSizeChat: 20, lineHeight: "relaxed", letterSpacing: "wide", emojiSize: 150, sidebarWidth: 120 });
    expect(css("--guild-font")).toBe("20px");
    expect(root.getAttribute("data-lh")).toBe("relaxed");
    expect(root.getAttribute("data-ls")).toBe("wide");
    expect(css("--emoji-scale")).toBe("1.5");
    expect(css("--sidebar-scale")).toBe("1.2");
    await apply({});
    expect(root.hasAttribute("data-lh")).toBe(false); // default removes the override
    expect(root.hasAttribute("data-ls")).toBe(false);
  });

  it("serverRailSize and codeFont", async () => {
    await apply({ serverRailSize: "large", codeFont: "menlo" });
    expect(root.getAttribute("data-rail")).toBe("large");
    expect(root.getAttribute("data-code")).toBe("menlo");
    await apply({ serverRailSize: "medium", codeFont: "default" });
    expect(root.hasAttribute("data-rail")).toBe(false);
    expect(root.hasAttribute("data-code")).toBe(false);
  });

  it("highContrast, largerTargets, focusRingStyle, dyslexiaSpacing, lowPowerMode set attributes (and remove them again)", async () => {
    await apply({
      highContrast: true,
      largerTargets: true,
      focusRingStyle: "thick",
      dyslexiaSpacing: true,
      lowPowerMode: true,
    });
    expect(root.getAttribute("data-contrast")).toBe("high");
    expect(root.getAttribute("data-targets")).toBe("large");
    expect(root.getAttribute("data-focus")).toBe("thick");
    expect(root.getAttribute("data-dyslexia")).toBe("on");
    expect(root.getAttribute("data-lowpower")).toBe("on");
    await apply({});
    for (const a of ["data-contrast", "data-targets", "data-focus", "data-dyslexia", "data-lowpower"])
      expect(root.hasAttribute(a), a).toBe(false);
  });

  it("reduceMotion and lowPowerMode switch animations off, even when the account setting has them on", async () => {
    await apply({ reduceMotion: "off" });
    expect(root.dataset.motion).toBe("on");
    await apply({ reduceMotion: "on" });
    expect(root.dataset.motion).toBe("off");
    await apply({ reduceMotion: "off", lowPowerMode: true });
    expect(root.dataset.motion).toBe("off");
    await apply({ reduceMotion: "off" }, { ...DEFAULT_SETTINGS, animations: false });
    expect(root.dataset.motion).toBe("off");
  });

  it("colorBlindPalette remaps the semantic colours, and off restores them", async () => {
    await apply({ colorBlindPalette: "deuteranopia" });
    expect(css("--color-red-500")).toBe("#d55e00");
    expect(css("--color-emerald-500")).toBe("#0072b2");
    expect(css("--color-amber-500")).not.toBe("");
    expect(css("--mention")).toBe("#cc79a7");
    await apply({ colorBlindPalette: "tritanopia" });
    expect(css("--color-red-500")).toBe("#c62828");
    await apply({ colorBlindPalette: "off" });
    expect(css("--color-red-500")).toBe("");
    expect(css("--mention")).toBe("");
  });

  it("customTheme applies whitelisted variables and the right mode; clearing it restores the built-in look", async () => {
    await apply({ customTheme: theme() });
    expect(css("--accent")).toBe("#ff0066");
    expect(css("--color-zinc-950")).toBe("#101014"); // dark base: bg
    expect(css("--color-zinc-900")).toBe("#1c1c22"); // surface
    expect(css("--radius-xl")).toBe("6px");
    expect(root.classList.contains("dark")).toBe(true);
    expect(root.dataset.customTheme).toBe("on");
    await apply({ customTheme: "" });
    expect(css("--color-zinc-950")).toBe("");
    expect(css("--radius-xl")).toBe("");
    expect(css("--accent")).not.toBe("#ff0066");
    expect(root.dataset.customTheme).toBeUndefined();
  });

  it("customTheme: a hostile or invalid stored theme is ignored, nothing is written", async () => {
    await apply({ customTheme: theme().replace("#ff0066", "url(https://evil.example/x)") });
    expect(css("--accent")).not.toContain("url");
    expect(root.dataset.customTheme).toBeUndefined();
    await apply({ customTheme: '{"__proto__":{"x":1}}' });
    expect(root.dataset.customTheme).toBeUndefined();
    // nothing outside the whitelist ever appears on <html>
    const names = Array.from({ length: root.style.length }, (_, i) => root.style.item(i));
    for (const n of names) expect(n.startsWith("--") || n === "color-scheme").toBe(true);
  });

  it("colour-blind palette wins over a custom theme's danger colour", async () => {
    await apply({ customTheme: theme(), colorBlindPalette: "protanopia" });
    expect(css("--color-red-500")).not.toBe("#ff7a7a");
    expect(css("--accent")).toBe("#ff0066");
  });

  it("the saved look for the next page load includes the attributes and the custom theme mode", async () => {
    await apply({ customTheme: theme(), highContrast: true });
    const saved = JSON.parse(localStorage.getItem("relay:appearance:v4")!);
    expect(saved.theme).toBe("dark");
    expect(saved.attrs["data-contrast"]).toBe("high");
    expect(saved.dark["--accent"]).toBe("#ff0066");
  });

  it("timeZone, dateFormat, firstDayOfWeek, numberFormat reach the formatters", async () => {
    await apply({ timeZone: "Asia/Tokyo", numberFormat: "arab" });
    expect(getTimeZone()).toBe("Asia/Tokyo");
    expect(intlLocale()).toContain("-u-nu-arab");
    await apply({ timeZone: "auto", numberFormat: "auto" });
    expect(getTimeZone()).toBeUndefined();
    expect(intlLocale()).not.toContain("-u-nu-arab");
    setRegion({ timeZone: "auto", firstDay: "auto", numeric: null });
  });

  it("experimentalFlags land in data-exp (only the setting's own list)", async () => {
    await apply({ experimentalFlags: ["timestampSeconds", "alwaysUnderlineLinks"] });
    expect(root.getAttribute("data-exp")).toBe("timestampSeconds alwaysUnderlineLinks");
    await apply({});
    expect(root.hasAttribute("data-exp")).toBe(false);
  });
});

describe("first paint", () => {
  it("clears the data-boot guard once the extras have applied (the painted look is not touched before that)", async () => {
    root.setAttribute("data-boot", "");
    await apply({ largerTargets: true });
    expect(root.hasAttribute("data-boot")).toBe(false);
    await apply({});
  });
});
