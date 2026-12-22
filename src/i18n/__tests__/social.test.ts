import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ar from "../social/ar";
import en from "../social/en";
import fr from "../social/fr";
import { REGISTRY, helpKey, labelKey, optionKey } from "../../../shared/settings";
import settingsAr from "../settings/ar";
import settingsEn from "../settings/en";
import settingsFr from "../settings/fr";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("social strings", () => {
  for (const [code, dict] of Object.entries({ ar, fr })) {
    it(`${code} has exactly the English keys and placeholders`, () => {
      expect(Object.keys(dict).sort()).toEqual(Object.keys(en).sort());
      for (const k of Object.keys(en)) {
        expect(dict[k], k).toBeTruthy();
        expect(placeholders(dict[k]), k).toEqual(placeholders(en[k]));
      }
    });
  }
  it("Arabic is real Arabic (every value has Arabic letters)", () => {
    for (const [k, v] of Object.entries(ar)) expect(v, k).toMatch(/[\u0600-\u06FF]/);
  });

  it("every social.* key used in the source exists (static and prefix-built keys)", () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) {
          if (n !== "__tests__" && n !== "i18n") walk(p);
        } else if (/\.(ts|tsx)$/.test(n) && !/\.test\./.test(n)) files.push(p);
      }
    };
    walk("src");
    const keys = new Set(Object.keys(en));
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(/["'`](social\.[A-Za-z0-9_.]+)(\$\{|["'`])/g)) {
        if (m[2] === "${") {
          expect(
            [...keys].some((k) => k.startsWith(m[1])),
            `${f}: ${m[1]}…`,
          ).toBe(true);
        } else expect(keys.has(m[1]), `${f}: ${m[1]}`).toBe(true);
      }
    }
  });
});

describe("registry notification strings in every language", () => {
  it("labels, help and option names for the 7c keys", () => {
    for (const d of REGISTRY.filter((x) => x.key.startsWith("notify"))) {
      for (const dict of [settingsEn, settingsAr, settingsFr]) {
        expect(dict[labelKey(d.key)], labelKey(d.key)).toBeTruthy();
        expect(dict[helpKey(d.key)], helpKey(d.key)).toBeTruthy();
        if (d.type === "enum")
          for (const o of d.options) expect(dict[optionKey(d.key, o)], `${d.key}.${o}`).toBeTruthy();
      }
    }
  });
});
