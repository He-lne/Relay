import { describe, expect, it } from "vitest";
import { DEFAULT_AUTOMOD, type AutomodConfig } from "../../../../shared/automod";
import { evaluate, fold, isExempt, linkHosts, repeatKey } from "../automod";

const cfg = (over: Partial<AutomodConfig> = {}): AutomodConfig => ({ ...DEFAULT_AUTOMOD, ...over });
const words = (...w: string[]) => cfg({ words: w });
const hit = (c: AutomodConfig, text: string) => evaluate(c, text);

describe("blocked words", () => {
  it("a word without * matches whole words only", () => {
    const c = words("bad");
    expect(hit(c, "this is bad").hit).toBe(true);
    expect(hit(c, "Bad!").hit).toBe(true);
    expect(hit(c, "badminton").hit).toBe(false);
    expect(hit(c, "not a baddie").hit).toBe(false);
  });

  it("wildcard truth table", () => {
    const table: [string, string, boolean][] = [
      ["bad*", "badminton", true],
      ["bad*", "xbad", false],
      ["*bad", "xbad", true],
      ["*bad", "badx", false],
      ["*bad*", "abadc", true],
      ["b*d", "bd", true],
      ["b*d", "bad", true],
      ["b*d", "bag", false],
      ["a*b*c", "axxbyyc", true],
      ["a*b*c", "axxcyyb", false],
      ["a*a", "a", false], // anchored ends cannot share one letter
      ["a*a", "aa", true],
      ["***", "anything", false], // all stars matches nothing, never everything
    ];
    for (const [pattern, text, want] of table)
      expect(hit(words(pattern), text).hit, `${pattern} vs ${text}`).toBe(want);
  });

  it("ignores case, accents, Arabic diacritics and zero-width characters", () => {
    expect(hit(words("cafe"), "un CAFÉ noir").hit).toBe(true);
    expect(hit(words("élève"), "Eleve").hit).toBe(true);
    expect(hit(words("مرحبا"), "مَرْحَبًا").hit).toBe(true);
    expect(hit(words("إسلام"), "اسلام").hit).toBe(true);
    expect(hit(words("bad"), "b\u200bad").hit).toBe(true);
  });

  it("works inside right-to-left text next to Latin", () => {
    expect(hit(words("spam"), "هذا spam رسالة").hit).toBe(true);
    expect(hit(words("رسالة"), "This رسالة here").hit).toBe(true);
    expect(hit(words("رسالة"), "رسائل").hit).toBe(false);
  });

  it("folds look-alikes (digits, symbols, Cyrillic)", () => {
    expect(hit(words("bad"), "b4d").hit).toBe(true);
    expect(hit(words("scam"), "$cam").hit).toBe(true);
    expect(hit(words("scam"), "ѕсаm").hit).toBe(true); // Cyrillic ѕ, с, а
    expect(fold("Ａ")).toBe("a");
  });

  it("hostile inputs finish quickly (no backtracking)", () => {
    const patterns = Array.from({ length: 100 }, (_, i) => `a*a*a*a*a*b${i}*`).concat(["*a*a*a*a*a*a*a*b"]);
    const c = cfg({ words: patterns.slice(0, 100) });
    const inputs = ["a".repeat(4096), "a ".repeat(2048), ("ab".repeat(30) + " ").repeat(60), "*".repeat(4096)];
    const t0 = performance.now();
    for (const text of inputs) evaluate(c, text);
    expect(performance.now() - t0).toBeLessThan(250);
    // Each single call stays far below a frame; the loop above is four calls with the worst shapes.
    const one = performance.now();
    evaluate(c, "a ".repeat(2048));
    expect(performance.now() - one).toBeLessThan(80);
  });

  it("only the first 4 KB are read", () => {
    expect(hit(words("bad"), "x ".repeat(3000) + "bad").hit).toBe(false);
    expect(hit(words("bad"), "bad " + "x".repeat(5000)).hit).toBe(true);
  });
});

describe("links", () => {
  it("extracts hosts from URLs with ports, credentials, paths and trailing punctuation", () => {
    expect(linkHosts("see https://user:pw@Example.COM:8080/a/b?c#d, and www.foo.org.")).toEqual([
      "example.com",
      "www.foo.org",
    ]);
    expect(linkHosts("no links, just example.com")).toEqual([]);
  });

  it("deny mode hits listed hosts and their subdomains only", () => {
    const c = cfg({ links: { mode: "deny", hosts: ["evil.example"] } });
    expect(hit(c, "http://evil.example/x").rule).toBe("link");
    expect(hit(c, "https://cdn.evil.example").hit).toBe(true);
    expect(hit(c, "https://notevil.example").hit).toBe(false);
    expect(hit(c, "https://good.example").hit).toBe(false);
  });

  it("allow mode hits everything not listed (an empty list blocks all links)", () => {
    const c = cfg({ links: { mode: "allow", hosts: ["friends.example"] } });
    expect(hit(c, "https://friends.example/a").hit).toBe(false);
    expect(hit(c, "https://other.example").hit).toBe(true);
    expect(hit(c, "no link at all").hit).toBe(false);
    expect(hit(cfg({ links: { mode: "allow", hosts: [] } }), "www.a.b").hit).toBe(true);
  });
});

describe("caps", () => {
  const c = cfg({ caps: { on: true, percent: 70 } });
  it("fires on shouting, not on short or uncased text", () => {
    expect(hit(c, "THIS IS ALL CAPITALS NOW").rule).toBe("caps");
    expect(hit(c, "OK THANKS").hit).toBe(false); // under 10 letters
    expect(hit(c, "This is a normal sentence with One Capital").hit).toBe(false);
    expect(hit(c, "مرحبا بكم في الخادم الجديد ١٢٣٤٥٦").hit).toBe(false);
    expect(hit(c, "ÉCOUTEZ TOUS CE QUE JE DIS").hit).toBe(true);
  });
  it("ignores links and mention tokens when counting", () => {
    expect(hit(c, "ok https://EXAMPLE.COM/ABCDEFGHIJKLMNOP <@abcdef-0000> hello there").hit).toBe(false);
  });
});

describe("repeated text", () => {
  const c = cfg({ repeat: { on: true, count: 3 } });
  it("catches the same message sent again, ignoring case and spacing", () => {
    const recent = [repeatKey("Buy now"), repeatKey("buy   NOW")];
    expect(evaluate(c, "buy now!", { recent }).rule).toBe("repeat");
    expect(evaluate(c, "something else", { recent }).hit).toBe(false);
    expect(evaluate(c, "buy now", { recent: [repeatKey("buy now")] }).hit).toBe(false); // needs 2 earlier copies
  });
  it("catches a stuttering message by itself", () => {
    expect(hit(c, "a".repeat(15)).rule).toBe("repeat");
    expect(hit(c, "go go go go go go").rule).toBe("repeat");
    expect(hit(c, "no no no yes").hit).toBe(false);
    expect(hit(c, "-".repeat(10)).hit).toBe(false);
  });
});

describe("exemptions and defaults", () => {
  it("exempts by channel or by role", () => {
    const c = cfg({ exemptChannels: ["c1"], exemptRoles: ["r1"] });
    expect(isExempt(c, { roleIds: [], channelId: "c1" })).toBe(true);
    expect(isExempt(c, { roleIds: ["r1"], channelId: "c2" })).toBe(true);
    expect(isExempt(c, { roleIds: ["r2"], channelId: "c2" })).toBe(false);
  });
  it("the default rules never hit anything", () => {
    expect(hit(DEFAULT_AUTOMOD, "ANYTHING https://x.y aaaaaaaaaaaaaaaaaaaaa").hit).toBe(false);
  });
});
