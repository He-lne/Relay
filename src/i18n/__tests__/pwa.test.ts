import { describe, expect, it } from "vitest";
import ar from "../pwa/ar";
import en from "../pwa/en";
import fr from "../pwa/fr";

describe("pwa strings", () => {
  for (const [code, dict] of Object.entries({ ar, fr })) {
    it(`${code} has exactly the English keys`, () => {
      const base = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, "");
      const bases = (d: Record<string, string>) => [...new Set(Object.keys(d).map(base))].sort();
      expect(bases(dict)).toEqual(bases(en));
      // every plural form the language needs
      const cats = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
      for (const k of Object.keys(en).filter((x) => x.endsWith("_other")))
        for (const c of cats) expect(dict, `${base(k)}_${c}`).toHaveProperty(`${base(k)}_${c}`);
    });
  }
  it("Arabic is real Arabic", () => {
    for (const [k, v] of Object.entries(ar)) expect(/[\u0600-\u06FF]/.test(v), k).toBe(true);
  });
});
