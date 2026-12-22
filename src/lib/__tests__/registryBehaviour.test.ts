import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXPERIMENTAL_FLAGS } from "../../../shared/settings";

/**
 * Every Phase 7 registry key must be read by code that changes behaviour. Walks src/ (not tests, not string packs, not the
 * generated settings page, which only renders controls) and requires the key as a word in at least one file.
 */
const KEYS = [
  "customTheme",
  "themePresets",
  "highContrast",
  "reduceMotion",
  "largerTargets",
  "focusRingStyle",
  "colorBlindPalette",
  "sidebarWidth",
  "serverRailSize",
  "fontSizeChat",
  "lineHeight",
  "letterSpacing",
  "dyslexiaSpacing",
  "emojiSize",
  "codeFont",
  "messageLayout",
  "messageGrouping",
  "dateSeparators",
  "usernameColorSource",
  "timeZone",
  "firstDayOfWeek",
  "numberFormat",
  "dateFormat",
  "lowPowerMode",
  "experimentalFlags",
  "notifyLevel",
  "notifySuppressEveryone",
  "notifySuppressRoles",
  "notifyMuteUntil",
  "notifyQuiet",
  "notifyQuietStart",
  "notifyQuietEnd",
  "notifyQuietDays",
  "notifyQuietTz",
  "notifyVolume",
  "notifyBadge",
  // Phase 8 moderation settings
  "automodHideMatches",
  "commandPickerEnabled",
  "confirmModActions",
  // Phase 9 PWA settings
  "pushEnabled",
  "appBadge",
  "offlineCache",
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__" || name === "i18n" || name === "all") continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

describe("registry entries have behaviour", () => {
  const files = walk("src").map((p) => ({ p, text: readFileSync(p, "utf8") }));
  for (const key of KEYS)
    it(`${key} is read by some code path`, () => {
      const re = new RegExp(`\\b${key}\\b`);
      // themePresets is the builder's own store (the builder reads and writes it); every other key must be read elsewhere.
      const skip = key === "themePresets" ? /AppearanceTools|DeviceTools/ : /AppearanceTools|ThemeBuilder|DeviceTools/;
      const hits = files.filter((f) => re.test(f.text) && !skip.test(f.p)).map((f) => f.p);
      expect(hits.length, `no code under src/ reads "${key}"`).toBeGreaterThan(0);
    });

  it("each experimental flag is read by name", () => {
    for (const flag of EXPERIMENTAL_FLAGS) {
      // read either through experimentalOn("flag") in code, or as a [data-exp~="flag"] selector in index.css
      const hit =
        walk("src").some((p) => !p.endsWith("experimental.ts") && readFileSync(p, "utf8").includes(`"${flag}"`)) ||
        readFileSync("src/index.css", "utf8").includes(`data-exp~="${flag}"`);
      expect(hit, flag).toBe(true);
    }
  });
});
