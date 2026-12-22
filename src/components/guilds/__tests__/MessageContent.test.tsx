// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerStrings } from "../../../i18n/core";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  s: {
    users: { "11111111-1111-1111-1111-111111111111": { id: "x", username: "ann", displayName: "Ann" } },
    structure: { roles: [], channels: [], me: { roleIds: [], perms: 0 } },
    meId: "me",
  } as Record<string, unknown>,
}));
vi.mock("../../../lib/guilds/guildStore", () => ({ useGuilds: (sel: (s: unknown) => unknown) => sel(state.s) }));

import { MessageContent } from "../MessageContent";

let host: HTMLDivElement;
let root: Root;
beforeAll(async () => {
  await registerStrings({
    en: () => import("../../../i18n/guilds/chan.en"),
    ar: () => import("../../../i18n/guilds/chan.ar"),
    fr: () => import("../../../i18n/guilds/chan.fr"),
  });
});
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));
const render = (text: string) => act(() => root.render(<MessageContent text={text} />));

describe("MessageContent", () => {
  it("only ever links http(s) and adds rel noopener", () => {
    render(
      "[x](javascript:alert(1)) <script>alert(1)</script> <img src=x onerror=alert(1)> https://example.com/a data:text/html,hi [y](vbscript:x)",
    );
    for (const a of host.querySelectorAll("a")) {
      expect(a.getAttribute("href")).toMatch(/^https?:\/\//);
      expect(a.getAttribute("rel")).toBe("noopener noreferrer");
      expect(a.getAttribute("target")).toBe("_blank");
    }
    expect(host.querySelectorAll("a").length).toBeLessThanOrEqual(1);
    expect(host.querySelector("script,img,iframe,object")).toBeNull();
    expect(host.textContent).toContain("<script>");
  });

  it("never creates an anchor with a non-http(s) href for hostile inputs", () => {
    const evil = [
      "[a](JaVaScRiPt:alert(1))",
      "[a](//evil.com)",
      "[a]( javascript:alert(1))",
      "![x](https://e.com/x.png)",
      '<a href="javascript:1">x</a>',
      "https://user:pw@example.com",
      "||<img src=x onerror=1>||",
      "```\n<script>1</script>\n```",
    ];
    for (const e of evil) {
      render(e);
      for (const a of host.querySelectorAll("a")) expect(a.getAttribute("href")).toMatch(/^https?:\/\//);
      expect(host.querySelector("script,img,iframe,object,style")).toBeNull();
    }
  });

  it("resolves user mentions and reveals spoilers with the keyboard", () => {
    render("hi <@11111111-1111-1111-1111-111111111111> ||secret||");
    expect(host.querySelector("[data-mention=user]")!.textContent).toBe("@Ann");
    const sp = host.querySelector<HTMLElement>("[role=button]")!;
    expect(sp.getAttribute("aria-label")).toContain("Spoiler");
    act(() => {
      sp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(host.querySelector("[role=button]")).toBeNull();
    expect(host.textContent).toContain("secret");
  });

  it("keeps a link inside an unrevealed spoiler inert (not focusable or clickable)", () => {
    render("||https://example.com/x||");
    const hidden = host.querySelector("[role=button] [aria-hidden=true]")!;
    expect(hidden.hasAttribute("inert")).toBe(true);
    expect(hidden.querySelector("a")).not.toBeNull();
  });

  it("shows a copy button on code blocks", () => {
    render("```\nconst a = 1\n```");
    expect(host.querySelector("pre code")!.textContent).toContain("const a = 1");
    expect(host.querySelector("button")!.textContent).toBe("Copy code");
  });
});
