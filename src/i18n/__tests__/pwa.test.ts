import { describe, expect, it } from "vitest";
import ar from "../pwa/ar";
import en from "../pwa/en";
import fr from "../pwa/fr";

describe("pwa strings", () => {
  for (const [code, dict] of Object.entries({ ar, fr })) {
    it(`${code} has exactly the English keys`, () => {
      expect(Object.keys(dict).sort()).toEqual(Object.keys(en).sort());
    });
  }
  it("Arabic is real Arabic", () => {
    for (const [k, v] of Object.entries(ar)) expect(/[\u0600-\u06FF]/.test(v), k).toBe(true);
  });
});
