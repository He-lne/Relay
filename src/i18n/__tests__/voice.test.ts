import { describe, expect, it } from "vitest";
import ar from "../guilds/voice.ar";
import en from "../guilds/voice.en";
import fr from "../guilds/voice.fr";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("voice strings", () => {
  for (const [code, dict] of Object.entries({ ar, fr })) {
    it(`${code} has exactly the English keys and placeholders`, () => {
      expect(Object.keys(dict).sort()).toEqual(Object.keys(en).sort());
      for (const k of Object.keys(en)) expect(placeholders(dict[k]), k).toEqual(placeholders(en[k]));
    });
  }
  it("states the encryption limit and the not-set-up state in every language", () => {
    for (const d of [en, ar, fr]) {
      expect(d["guild.voice.notice"]).toBeTruthy();
      expect(d["guild.voice.notConfigured"]).toBeTruthy();
    }
    expect(en["guild.voice.notice"]).toBe("Voice is encrypted in transit, not end-to-end.");
    expect(en["guild.voice.notConfigured"]).toBe("Voice is not set up on this server");
  });
  it("Arabic is real Arabic, not English", () => {
    for (const [k, v] of Object.entries(ar)) expect(/[\u0600-\u06FF]/.test(v) || /^\{|^\d/.test(v), k).toBe(true);
  });
});
