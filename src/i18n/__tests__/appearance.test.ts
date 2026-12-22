import { describe, expect, it } from "vitest";
import { REGISTRY, helpKey, labelKey, optionKey } from "../../../shared/settings";
import { EXPERIMENTAL_FLAGS } from "../../../shared/settings";
import en from "../appearance/en";
import ar from "../appearance/ar";
import fr from "../appearance/fr";
import settingsEn from "../settings/en";
import settingsAr from "../settings/ar";
import settingsFr from "../settings/fr";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const NEW_KEYS = [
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
  "dateSeparators",
  "usernameColorSource",
  "timeZone",
  "firstDayOfWeek",
  "numberFormat",
  "dateFormat",
  "lowPowerMode",
  "experimentalFlags",
];

describe("appearance string pack", () => {
  it("has the same keys in en, ar and fr, none empty", () => {
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort());
    for (const [lang, pack] of [
      ["en", en],
      ["ar", ar],
      ["fr", fr],
    ] as const)
      for (const [k, v] of Object.entries(pack)) expect(v.trim(), `${lang}:${k}`).not.toBe("");
  });
  it("uses the same placeholders in every language", () => {
    for (const k of Object.keys(en)) {
      expect(placeholders(ar[k]), `ar:${k}`).toEqual(placeholders(en[k]));
      expect(placeholders(fr[k]), `fr:${k}`).toEqual(placeholders(en[k]));
    }
  });
  it("covers every key the components use", async () => {
    const { readFileSync } = await import("node:fs");
    const files = ["ThemeBuilder", "DeviceTools", "AppearanceTools", "ResetThemeButton"].map((f) =>
      readFileSync(`src/components/settings/${f}.tsx`, "utf8"),
    );
    const used = new Set<string>();
    for (const src of files) for (const m of src.matchAll(/["'`](appearance\.[\w.${}]+)["'`]/g)) used.add(m[1]);
    for (const k of used) {
      if (k.includes("${")) continue; // built at run time: checked below
      expect(en[k], k).toBeTruthy();
    }
    for (const t of ["accent", "accent2", "bg", "surface", "text", "muted", "link", "danger", "mention"])
      expect(en[`appearance.token.${t}`]).toBeTruthy();
    for (const e of ["too_large", "not_json", "bad_shape", "bad_theme", "too_many"])
      expect(en[`appearance.import.${e}`]).toBeTruthy();
    for (const b of ["light", "dark"]) expect(en[`appearance.base.${b}`]).toBeTruthy();
  });
});

describe("new registry entries are named in en, ar and fr", () => {
  for (const [lang, pack] of [
    ["en", settingsEn],
    ["ar", settingsAr],
    ["fr", settingsFr],
  ] as const)
    it(`${lang}: label, help and every option`, () => {
      for (const key of NEW_KEYS) {
        const def = REGISTRY.find((d) => d.key === key);
        expect(def, key).toBeTruthy();
        expect(pack[labelKey(key)], `${lang} ${labelKey(key)}`).toBeTruthy();
        expect(pack[helpKey(key)], `${lang} ${helpKey(key)}`).toBeTruthy();
        if (def!.type === "enum")
          for (const o of def!.options) expect(pack[optionKey(key, o)], `${lang} ${key}.${o}`).toBeTruthy();
      }
      for (const f of EXPERIMENTAL_FLAGS) expect(pack[`settings.experimentalFlags.flag.${f}`], f).toBeTruthy();
    });
});
