import { describe, expect, it } from "vitest";
import { P } from "../../../shared/permissions";
import ar from "../guilds/manage.ar";
import en from "../guilds/manage.en";
import fr from "../guilds/manage.fr";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("manage strings", () => {
  for (const [code, dict] of Object.entries({ ar, fr })) {
    it(`${code} has exactly the English keys and placeholders`, () => {
      expect(Object.keys(dict).sort()).toEqual(Object.keys(en).sort());
      for (const k of Object.keys(en)) expect(placeholders(dict[k]), k).toEqual(placeholders(en[k]));
    });
  }
  it("names and describes every permission bit in every language", () => {
    for (const dict of [en, ar, fr])
      for (const n of Object.keys(P)) {
        expect(dict[`guild.manage.perm.${n}`], n).toBeTruthy();
        expect(dict[`guild.manage.perm.${n}.desc`], n).toBeTruthy();
      }
  });
});
