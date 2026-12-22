// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerStrings } from "../../../i18n/core";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../../lib/api")>()),
  request: h.request,
}));
vi.mock("../../../lib/guilds/guildStore", async () => {
  const state = {
    users: {
      u1: {
        id: "u1",
        username: "ana",
        displayName: "Ana K",
        nickname: "Annie",
        pronouns: "she/her",
        bannerColor: "#336699",
        profileAccent: "#cc3366",
        statusText: "Lunch",
        statusEmoji: "🍕",
        statusExpiresAt: null,
      },
    },
    members: [{ userId: "u1", joinedAt: Date.UTC(2026, 0, 5), roleIds: ["r1"], nickname: "Annie" }],
    structure: {
      roles: [{ id: "r1", name: "Moderator", color: "#00aa00", position: 2, perms: 0 }],
      channels: [],
      me: { roleIds: [] },
    },
    meId: "u2",
  };
  return { useGuilds: (sel: (s: unknown) => unknown) => sel(state) };
});

import { ProfileCardHost } from "../ProfileCard";
import { closeProfileCard, openProfileCard } from "../../../lib/guilds/profileCard";

let host: HTMLDivElement;
let root: Root;
beforeAll(async () => {
  const en = (await import("../../../i18n/social/en")).default;
  await registerStrings({
    en: async () => ({ default: en }),
    ar: async () => ({ default: en }),
    fr: async () => ({ default: en }),
  });
});
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  localStorage.clear();
  h.request.mockReset();
});
afterEach(() => {
  act(() => closeProfileCard());
  act(() => root.unmount());
  host.remove();
});

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
};
const profile = (over: Record<string, unknown> = {}) => ({
  profile: {
    id: "u1",
    username: "ana",
    displayName: "Ana K",
    avatarVersion: null,
    bio: "hello",
    pronouns: "she/her",
    statusText: "Lunch",
    statusEmoji: "🍕",
    statusExpiresAt: null,
    bannerColor: "#336699",
    profileAccent: "#cc3366",
    ...over,
  },
});
const open = async () => {
  act(() => root.render(<ProfileCardHost />));
  act(() => openProfileCard("u1", null));
  await flush();
};

describe("ProfileCard", () => {
  it("shows nickname, real names, pronouns, status, roles, joined date, and fetches the profile once", async () => {
    h.request.mockResolvedValue(profile());
    await open();
    const dlg = document.querySelector('[role="dialog"]')!;
    expect(dlg.getAttribute("aria-label")).toBe("Profile of Annie");
    expect(dlg.textContent).toContain("Annie");
    expect(dlg.textContent).toContain("Ana K");
    expect(dlg.textContent).toContain("@ana");
    expect(dlg.textContent).toContain("she/her");
    expect(dlg.textContent).toContain("Lunch");
    expect(dlg.textContent).toContain("🍕");
    expect(dlg.textContent).toContain("Moderator");
    expect(dlg.textContent).toContain("Joined");
    expect(dlg.textContent).toContain("hello");
    expect(h.request).toHaveBeenCalledTimes(1);
    expect(h.request).toHaveBeenCalledWith("/api/users/u1/profile");
  });

  it("404 shows a neutral unavailable state with no member data", async () => {
    const { ApiError } = await import("../../../lib/api");
    h.request.mockRejectedValue(new ApiError(404, "User not found."));
    await open();
    const dlg = document.querySelector('[role="dialog"]')!;
    expect(dlg.textContent).toContain("This profile is unavailable.");
    expect(dlg.textContent).not.toContain("Annie");
    expect(dlg.textContent).not.toContain("@ana");
  });

  it("renders a hostile bio safely: no HTML, no images, no scripts, safe links only", async () => {
    const bio = [
      '<img src=x onerror="alert(1)"> <script>alert(2)</script> <b>bold</b>',
      "[click](javascript:alert(3)) [data](data:text/html,<script>alert(4)</script>)",
      "![pic](https://evil.example/track.png)",
      "[ok](https://example.com/a?b=1) <a href='https://evil.example'>raw</a>",
      "<iframe src=//evil.example></iframe> `<svg onload=alert(5)>` https://example.org",
    ].join("\n");
    h.request.mockResolvedValue(profile({ bio }));
    await open();
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement;
    const about = dlg.querySelector('section[aria-label="About"]')!;
    expect(about).toBeTruthy();
    expect(
      about.querySelector("img, script, iframe, svg, object, embed, style, form, input, button, [style]"),
    ).toBeNull();
    for (const el of dlg.querySelectorAll("*"))
      for (const a of el.getAttributeNames()) expect(a.startsWith("on"), `${el.tagName} ${a}`).toBe(false);
    const links = [...dlg.querySelectorAll("a")];
    for (const a of links) {
      expect(a.getAttribute("href")).toMatch(/^https?:\/\//);
      expect(a.getAttribute("rel")).toContain("noopener");
      expect(a.getAttribute("target")).toBe("_blank");
    }
    // the bad schemes survive only as inert text, never in an attribute
    for (const el of dlg.querySelectorAll("*"))
      for (const a of el.getAttributeNames())
        expect(el.getAttribute(a), `${el.tagName} ${a}`).not.toMatch(/^\s*(javascript|data):/i);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://evil.example/track.png",
      "https://example.com/a?b=1",
      "https://evil.example/",
      "https://example.org/",
    ]);
    // the raw HTML shows up as inert text, not elements
    expect(dlg.textContent).toContain("<script>alert(2)</script>");
  });

  it("a bio can never look like a mention of you, a role or @everyone", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    h.request.mockResolvedValue(profile({ bio: `<@${id}> <@&${id}> <#${id}> @everyone` }));
    await open();
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg.querySelector("[data-mention]")).toBeNull();
    expect(dlg.textContent).toContain("@everyone".replace("@", "@\u200B"));
  });

  it("Escape closes it and focus returns to the opener", async () => {
    h.request.mockResolvedValue(profile());
    const opener = document.createElement("button");
    document.body.append(opener);
    act(() => root.render(<ProfileCardHost />));
    act(() => openProfileCard("u1", opener));
    await flush();
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement;
    act(() => {
      dlg.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("an expired status in the profile is not shown", async () => {
    h.request.mockResolvedValue(profile({ statusExpiresAt: Date.now() - 1000 }));
    await open();
    expect(document.querySelector('[data-testid="profile-status"]')).toBeNull();
  });
});
