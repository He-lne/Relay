import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../markdown";

const MAX = 32_000;
const cases: Record<string, string> = {
  stars: "*a ".repeat(MAX / 3),
  openers: "**a ".repeat(MAX / 4),
  underscores: "_x".repeat(MAX / 2),
  pipes: "||a".repeat(MAX / 3),
  backticks: "`a".repeat(MAX / 2),
  urls: "https://:".repeat(MAX / 9),
  urlPunct: ("https://a" + ".".repeat(1990) + "x ").repeat(MAX / 2000),
  nested: "**_~~||".repeat(MAX / 7),
  quotes: "> a\n".repeat(MAX / 4),
  list: "- a\n".repeat(MAX / 4),
  fences: "```\n".repeat(MAX / 4),
  tokens: "<@".repeat(MAX / 2),
  mixed: "*_~|`<@h".repeat(MAX / 8),
};

describe("markdown on hostile input", () => {
  for (const [name, src] of Object.entries(cases)) {
    it(`${name} parses in under 2000 ms`, () => {
      const t = performance.now();
      parseMarkdown(src);
      const ms = performance.now() - t;
      expect(ms).toBeLessThan(2000);
    });
  }
});
