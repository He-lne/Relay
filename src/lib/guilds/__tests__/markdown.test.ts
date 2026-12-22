import { describe, expect, it } from "vitest";
import { extractMentions, parseInline, parseMarkdown, safeHref } from "../markdown";

const U = "11111111-1111-1111-1111-111111111111";
const R = "22222222-2222-2222-2222-222222222222";

describe("markdown", () => {
  it("parses emphasis, code and spoilers", () => {
    expect(parseInline("a **b** `c` ||d||")).toEqual([
      { t: "text", v: "a " },
      { t: "bold", c: [{ t: "text", v: "b" }] },
      { t: "text", v: " " },
      { t: "code", v: "c" },
      { t: "text", v: " " },
      { t: "spoiler", c: [{ t: "text", v: "d" }] },
    ]);
  });
  it("keeps fenced code verbatim", () => {
    expect(parseMarkdown("```js\n**x**\n```")).toEqual([{ t: "code", lang: "js", v: "**x**" }]);
  });
  it("only links http(s)", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("https://u:p@evil.test/")).toBeNull();
    expect(safeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    const out = parseInline("see https://example.com/x, ok");
    expect(out[1]).toMatchObject({ t: "link", href: "https://example.com/x" });
  });
  it("never produces a link from javascript: or data: text", () => {
    for (const s of ["javascript:alert(1)", "data:text/html,<b>x</b>", "<a href=\"javascript:1\">x</a>"]) {
      const walk = (n: unknown): boolean =>
        Array.isArray(n) ? n.some(walk) : !!n && typeof n === "object" && (("href" in n) || Object.values(n).some(walk));
      expect(walk(parseMarkdown(s))).toBe(false);
    }
  });
  it("reads mention tokens and extracts them", () => {
    const m = extractMentions(`hi <@${U}> and <@&${R}> @everyone <#${U}>`);
    expect(m).toEqual({ users: [U], roles: [R], everyone: true });
  });
  it("does not treat a@everyone as a mention", () => {
    expect(extractMentions("mail a@everyone.com").everyone).toBe(false);
  });
  it("caps recursion and survives hostile input", () => {
    const s = "**".repeat(5000) + "_".repeat(5000) + "||".repeat(3000);
    expect(() => parseMarkdown(s)).not.toThrow();
  });
  it("lists and quotes", () => {
    expect(parseMarkdown("> q\n- a\n- b")).toMatchObject([{ t: "quote" }, { t: "list", ordered: false }]);
  });
});
