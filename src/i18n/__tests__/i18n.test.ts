import { afterEach, describe, expect, it } from "vitest";
import ar from "../ar";
import { formatNumber, setArabicDigits, registerStrings, setLocale, translate, translateDynamic } from "../core";
import { en } from "../en";
import fr from "../fr";
import { loadSettingsStrings } from "../settingsStrings";
import settingsAr from "../settings/ar";
import settingsEn from "../settings/en";
import settingsFr from "../settings/fr";
import tabsAr from "../tabs/ar";
import tabsEn from "../tabs/en";
import tabsFr from "../tabs/fr";

const FORMS = /_(zero|one|two|few|many|other)$/;
const base = (key: string) => key.replace(FORMS, "");
const placeholders = (text: string) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
// The on-demand packs (generated Settings page) are held to the same rules as the main files.
const langs = { ar: { ...ar, ...settingsAr, ...tabsAr }, fr: { ...fr, ...settingsFr, ...tabsFr } } as const;
const english = { ...(en as Record<string, string>), ...settingsEn, ...tabsEn };

/** Groups keys by their base: plural forms share one. */
function groups(dict: Record<string, string>) {
  const out = new Map<string, string[]>();
  for (const k of Object.keys(dict)) out.set(base(k), [...(out.get(base(k)) ?? []), k]);
  return out;
}

describe("strings files", () => {
  for (const [code, dict] of Object.entries(langs)) {
    describe(code, () => {
      it("has exactly the keys of English", () => {
        const want = new Set(groups(english).keys());
        const have = new Set(groups(dict).keys());
        expect([...want].filter((k) => !have.has(k))).toEqual([]);
        expect([...have].filter((k) => !want.has(k))).toEqual([]);
      });

      it("has every plural form the language needs", () => {
        const cats = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
        for (const [b, keys] of groups(english)) {
          if (!keys.some((k) => FORMS.test(k))) continue;
          for (const c of cats) expect(dict, `${b}_${c}`).toHaveProperty(`${b}_${c}`);
        }
      });

      it("uses the same {placeholders} as English", () => {
        for (const [b, keys] of groups(english)) {
          const allowed = new Set(keys.flatMap((k) => [...placeholders(english[k])]));
          const forms = groups(dict).get(b) ?? [];
          for (const k of forms) {
            const used = placeholders(dict[k]);
            for (const p of used) expect(allowed, `${k} uses {${p}}`).toContain(p);
            // The catch-all form must mention everything English does.
            if (k === b || k.endsWith("_other")) {
              const need = placeholders(english[k] ?? english[`${b}_other`] ?? english[b]);
              expect([...used].sort(), k).toEqual([...need].sort());
            }
          }
        }
      });

      it("has no empty strings", () => {
        for (const [k, v] of Object.entries(dict)) expect(v.trim().length, k).toBeGreaterThan(0);
      });
    });
  }
});

describe("translate()", () => {
  afterEach(async () => {
    setArabicDigits(false);
    await setLocale("en", false);
  });

  it("fills placeholders and picks plural forms", () => {
    expect(translate("room.mentions", { count: 1 })).toBe("1 mention");
    expect(translate("room.mentions", { count: 3 })).toBe("3 mentions");
  });

  it("uses Arabic plural categories and keeps Western digits by default", async () => {
    await setLocale("ar", false);
    expect(translate("room.mentions", { count: 2 })).toBe("إشارتان");
    expect(translate("room.mentions", { count: 3 })).toBe("3 إشارات");
    expect(translate("room.mentions", { count: 11 })).toBe("11 إشارة");
  });

  it("can show Arabic-Indic digits when asked", async () => {
    await setLocale("ar", false);
    setArabicDigits(true);
    expect(formatNumber(2026)).toBe("٢٬٠٢٦");
  });

  it("sets lang and dir on <html>", async () => {
    await setLocale("ar", false);
    expect(document.documentElement.lang).toBe("ar");
    expect(document.documentElement.dir).toBe("rtl");
    await setLocale("fr", false);
    expect(document.documentElement.dir).toBe("ltr");
  });
});

describe("string packs", () => {
  afterEach(() => setLocale("en", false));

  it("load on demand, follow the language and fall back to English", async () => {
    expect(translateDynamic("settings.theme.label")).toBe("settings.theme.label");
    await loadSettingsStrings();
    expect(translateDynamic("settings.theme.label")).toBe("Theme");
    await setLocale("fr", false);
    expect(translateDynamic("settings.theme.label")).toBe(settingsFr["settings.theme.label"]);
    await setLocale("ar", false);
    expect(translateDynamic("settings.ui.results", { count: 3 })).toBe(
      settingsAr["settings.ui.results_few"].replace("{count}", "3"),
    );
  });
});

describe("registering packs at the same time", () => {
  it("keeps every pack even when the first one loads last", async () => {
    const slow = {
      en: () =>
        new Promise<{ default: Record<string, string> }>((r) =>
          setTimeout(() => r({ default: { "race.a": "A" } }), 30),
        ),
      ar: async () => ({ default: {} }),
      fr: async () => ({ default: {} }),
    };
    const fast = {
      en: async () => ({ default: { "race.b": "B" } }),
      ar: async () => ({ default: {} }),
      fr: async () => ({ default: {} }),
    };
    await Promise.all([registerStrings(slow), registerStrings(fast)]);
    expect(translateDynamic("race.a")).toBe("A");
    expect(translateDynamic("race.b")).toBe("B");
  });
});
