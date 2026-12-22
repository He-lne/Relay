import { describe, expect, it } from "vitest";
import { AUTOMOD_LIMITS, DEFAULT_AUTOMOD, hasClientRules, loadAutomod, parseAutomod } from "../automod";

describe("parseAutomod", () => {
  it("accepts the defaults and round-trips", () => {
    expect(parseAutomod(DEFAULT_AUTOMOD)).toEqual(DEFAULT_AUTOMOD);
    expect(loadAutomod(JSON.stringify(DEFAULT_AUTOMOD))).toEqual(DEFAULT_AUTOMOD);
  });
  it("normalises words and hosts and drops duplicates", () => {
    const c = parseAutomod({
      ...DEFAULT_AUTOMOD,
      words: [" bad ", "bad", "ok*"],
      links: { mode: "deny", hosts: ["Evil.Example."] },
    });
    expect(c.words).toEqual(["bad", "ok*"]);
    expect(c.links.hosts).toEqual(["evil.example"]);
  });
  it("rejects bad shapes, ranges, whitespace, star-only words and bad hosts", () => {
    const bad = (o: object) => expect(() => parseAutomod({ ...DEFAULT_AUTOMOD, ...o })).toThrow();
    bad({ words: ["a b"] });
    bad({ words: ["***"] });
    bad({ words: [1] });
    bad({ links: { mode: "deny", hosts: ["http://x.com/a"] } });
    bad({ links: { mode: "weird", hosts: [] } });
    bad({ caps: { on: true, percent: 49 } });
    bad({ repeat: { on: true, count: 11 } });
    bad({ client: "nuke" });
    bad({ words: ["x".repeat(33)] });
    bad({ exemptChannels: Array.from({ length: 11 }, () => crypto.randomUUID()) });
    expect(() => parseAutomod(null)).toThrow();
    expect(() => parseAutomod([])).toThrow();
  });
  it("caps words and hosts at 100 together and the JSON at 2 KB", () => {
    const w = Array.from({ length: AUTOMOD_LIMITS.entries }, (_, i) => "w" + i);
    expect(parseAutomod({ ...DEFAULT_AUTOMOD, words: w }).words).toHaveLength(100);
    expect(() => parseAutomod({ ...DEFAULT_AUTOMOD, words: w, links: { mode: "deny", hosts: ["a.example"] } })).toThrow(
      /at most 100/,
    );
    const fat = Array.from({ length: 100 }, (_, i) => ("y".repeat(30) + i).slice(0, 32));
    expect(() => parseAutomod({ ...DEFAULT_AUTOMOD, words: fat })).toThrow(/too large/);
  });
  it("a damaged stored value falls back to the defaults", () => {
    expect(loadAutomod("{nope")).toEqual(DEFAULT_AUTOMOD);
    expect(loadAutomod(undefined)).toEqual(DEFAULT_AUTOMOD);
  });
  it("hasClientRules tells whether the evaluator is needed", () => {
    expect(hasClientRules(DEFAULT_AUTOMOD)).toBe(false);
    expect(hasClientRules({ ...DEFAULT_AUTOMOD, words: ["x"] })).toBe(true);
    expect(hasClientRules({ ...DEFAULT_AUTOMOD, rate: { ...DEFAULT_AUTOMOD.rate, on: true } })).toBe(false);
    expect(hasClientRules(null)).toBe(false);
  });
});
