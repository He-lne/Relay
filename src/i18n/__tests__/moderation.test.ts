import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, REPORT_REASONS } from "../../../shared/moderation";
import ar from "../moderation/ar";
import en from "../moderation/en";
import fr from "../moderation/fr";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("moderation strings", () => {
  for (const [code, dict] of Object.entries({ ar, fr })) {
    it(`${code} has exactly the English keys and placeholders`, () => {
      expect(Object.keys(dict).sort()).toEqual(Object.keys(en).sort());
      for (const k of Object.keys(en)) {
        expect(dict[k], k).toBeTruthy();
        expect(placeholders(dict[k]), k).toEqual(placeholders(en[k]));
      }
    });
  }
  it("Arabic is real Arabic", () => {
    for (const [k, v] of Object.entries(ar))
      if (v.replace(/\{\w+\}/g, "").trim()) expect(v, k).toMatch(/[\u0600-\u06FF]/);
  });
  it("names every audit action (label and sentence) and every report reason", () => {
    for (const a of AUDIT_ACTIONS) {
      expect(en[`guild.mod.audit.action.${a}`], a).toBeTruthy();
      expect(en[`guild.mod.audit.sentence.${a}`], a).toBeTruthy();
    }
    for (const r of REPORT_REASONS) expect(en[`guild.mod.report.reason.${r}`], r).toBeTruthy();
  });
  it("every guild.mod.* key used in the source exists (static and prefix-built keys)", () => {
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
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/"(guild\.mod\.[A-Za-z0-9_.]+)"/g))
        expect(keys.has(m[1]), `${f}: ${m[1]}`).toBe(true);
      for (const m of src.matchAll(/`(guild\.mod\.[A-Za-z0-9_.]*)\$\{/g))
        expect(
          [...keys].some((k) => k.startsWith(m[1])),
          `${f}: prefix ${m[1]}`,
        ).toBe(true);
    }
  });
});
