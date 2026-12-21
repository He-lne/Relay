// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { plainText, RichText } from "../richText";

const html = (text: string) => renderToStaticMarkup(<RichText text={text} tinted={false} me="me" />);

describe("richText", () => {
  it("leaves plain text alone", () => {
    expect(html("just words")).toBe("just words");
  });

  it("renders basic marks as elements", () => {
    expect(html("**bold**")).toContain("<strong");
    expect(html("`code`")).toContain("<code");
    expect(html("~~gone~~")).toMatch(/<(s|del)\b/);
  });

  it("never injects HTML from the message", () => {
    const out = html("<img src=x onerror=alert(1)> **hi**");
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  });

  it("links open safely", () => {
    const out = html("see https://example.com/a now");
    expect(out).toContain('href="https://example.com/a"');
    expect(out).toMatch(/rel="[^"]*noopener/);
  });

  it("does not make javascript: links", () => {
    expect(html("javascript:alert(1)")).not.toContain("<a");
  });

  it("highlights mentions", () => {
    expect(html("hi @someone")).toContain("@someone");
  });

  it("plainText strips marks", () => {
    expect(plainText("**bold** and `code` and ||secret||")).toBe("bold and code and ▒▒▒");
    expect(plainText("```js\nlet a\n```")).toBe("let a\n");
  });
});
