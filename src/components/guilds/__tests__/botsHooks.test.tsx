// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { P } from "../../../../shared/permissions";
import { registerStrings } from "../../../i18n/core";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => {
  let state: Record<string, unknown> = {};
  const listeners = new Set<() => void>();
  return {
    api: {
      webhooks: vi.fn(),
      createWebhook: vi.fn(),
      rotateWebhook: vi.fn(),
      deleteWebhook: vi.fn(),
      editChannel: vi.fn(async () => ({ ok: true })),
      bots: vi.fn(),
      createBot: vi.fn(),
      rotateBot: vi.fn(),
      deleteBot: vi.fn(),
    },
    refreshStructure: vi.fn(async () => {}),
    get: () => state,
    set(s: Record<string, unknown>) {
      state = s;
      listeners.forEach((l) => l());
    },
    sub: (cb: () => void) => (listeners.add(cb), () => listeners.delete(cb)),
  };
});

vi.mock("../../../lib/guilds/guildApi", () => ({ guildApi: h.api }));
vi.mock("../../../lib/guilds/guildStore", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    refreshStructure: h.refreshStructure,
    useGuilds: (sel: (s: unknown) => unknown) => useSyncExternalStore(h.sub, () => sel(h.get())),
  };
});
vi.mock("../../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../../lib/api")>()),
  api: { admin: { site: vi.fn(), updateSite: vi.fn() } },
}));

import { api } from "../../../lib/api";
import { SiteControls } from "../../admin/SiteControls";
import { BotManager } from "../mod/BotManager";
import { WebhookManager } from "../mod/WebhookManager";

const state = (perms: number) => ({
  activeGuild: "g1",
  structure: {
    me: { perms, roleIds: [] },
    channels: [
      { id: "c1", name: "general", type: "text", allowPlain: false },
      { id: "c2", name: "alerts", type: "text", allowPlain: true },
    ],
  },
});

let host: HTMLDivElement;
let root: Root;
beforeAll(async () => {
  await registerStrings({
    en: () => import("../../../i18n/moderation/en"),
    ar: () => import("../../../i18n/moderation/ar"),
    fr: () => import("../../../i18n/moderation/fr"),
  });
  await registerStrings({
    en: () => import("../../../i18n/guilds/manage.en"),
    ar: () => import("../../../i18n/guilds/manage.ar"),
    fr: () => import("../../../i18n/guilds/manage.fr"),
  });
});
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  Object.values(h.api).forEach((f) => f.mockClear());
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const mount = async (el: React.ReactNode, s: Record<string, unknown> = state(P.view)) => {
  h.set(s);
  await act(async () => root.render(el));
};
const byLabel = (label: string) =>
  [...document.body.querySelectorAll("button")].find(
    (b) => (b.textContent ?? "").trim() === label || b.getAttribute("aria-label") === label,
  )!;
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const type = (id: string, value: string) =>
  act(async () => {
    const el = document.getElementById(id) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

const hook = { id: "w1", channelId: "c1", name: "CI", avatarColor: null, createdBy: "u", createdAt: 1 };
const bot = {
  id: "b1",
  name: "Helper",
  avatarColor: null,
  createdBy: "u",
  createdAt: 1,
  scopes: ["commands"],
  commandCount: 3,
  online: true,
};

describe("WebhookManager", () => {
  it("lists hooks, creates one and shows the link once", async () => {
    h.api.webhooks.mockResolvedValue([hook]);
    h.api.createWebhook.mockResolvedValue({ webhook: hook, token: "t", path: "/api/hooks/secret123" });
    await mount(<WebhookManager onClose={() => {}} />);
    expect(document.body.textContent).toContain("CI");
    expect(byLabel("Create webhook").disabled).toBe(true);
    await type("hook-name", "Deploys");
    await click(byLabel("Create webhook"));
    expect(h.api.createWebhook).toHaveBeenCalledWith("g1", { channelId: "c1", name: "Deploys" });
    expect(document.body.textContent).toContain("/api/hooks/secret123");
    expect(document.querySelector('[role="status"]')).not.toBeNull();
  });

  it("only shows the plaintext-channel toggles to people who manage channels, and saves them", async () => {
    h.api.webhooks.mockResolvedValue([]);
    await mount(<WebhookManager onClose={() => {}} />, state(P.view));
    expect(document.querySelectorAll('input[type="checkbox"]').length).toBe(0);
    await mount(<WebhookManager onClose={() => {}} />, state(P.view | P.manageChannels));
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((b) => b.checked)).toEqual([false, true]);
    await click(boxes[0]!);
    expect(h.api.editChannel).toHaveBeenCalledWith("g1", "c1", { allowPlain: true });
    expect(h.refreshStructure).toHaveBeenCalled();
  });

  it("asks before re-keying and deleting", async () => {
    h.api.webhooks.mockResolvedValue([hook]);
    h.api.rotateWebhook.mockResolvedValue({ token: "t", path: "/api/hooks/new" });
    h.api.deleteWebhook.mockResolvedValue({ ok: true });
    await mount(<WebhookManager onClose={() => {}} />);
    await click(byLabel("Make a new link for CI"));
    expect(h.api.rotateWebhook).not.toHaveBeenCalled();
    await click([...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "New link").at(-1)!);
    expect(h.api.rotateWebhook).toHaveBeenCalledWith("g1", "w1");
    expect(document.body.textContent).toContain("/api/hooks/new");
    expect(h.api.deleteWebhook).not.toHaveBeenCalled();
  });
});

describe("BotManager", () => {
  it("creates a bot with the chosen scopes and shows the token once", async () => {
    h.api.bots.mockResolvedValue([bot]);
    h.api.createBot.mockResolvedValue({ bot, token: "tok_abc" });
    await mount(<BotManager onClose={() => {}} />);
    expect(document.body.textContent).toContain("Helper");
    expect(document.body.textContent).toContain("Online");
    await type("bot-name", "Newbie");
    await click(byLabel("Create bot"));
    expect(h.api.createBot).toHaveBeenCalledWith("g1", { name: "Newbie", scopes: ["commands"] });
    expect(document.body.textContent).toContain("tok_abc");
  });

  it("cannot create a bot with no scope", async () => {
    h.api.bots.mockResolvedValue([]);
    await mount(<BotManager onClose={() => {}} />);
    await type("bot-name", "X");
    const first = document.querySelector<HTMLInputElement>('fieldset input[type="checkbox"]')!;
    await click(first);
    expect(byLabel("Create bot").disabled).toBe(true);
  });

  it("shows an error when the list fails", async () => {
    h.api.bots.mockRejectedValue(new Error("boom"));
    await mount(<BotManager onClose={() => {}} />);
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
  });
});

describe("SiteControls bots toggle", () => {
  it("flips site.bots and reports it", async () => {
    const site = { bots: true, announcement: null };
    (api.admin.site as ReturnType<typeof vi.fn>).mockResolvedValue({ site });
    (api.admin.updateSite as ReturnType<typeof vi.fn>).mockResolvedValue({ site: { ...site, bots: false } });
    const onToast = vi.fn();
    await mount(<SiteControls onToast={onToast} />);
    const sw = document.querySelector<HTMLElement>('[role="switch"][aria-label="Webhooks and bots"]')!;
    expect(sw.getAttribute("aria-checked")).toBe("true");
    await click(sw);
    expect(api.admin.updateSite).toHaveBeenCalledWith({ bots: false });
    expect(onToast).toHaveBeenCalledWith("Webhooks and bots turned off");
    expect(
      document.querySelector('[role="switch"][aria-label="Webhooks and bots"]')!.getAttribute("aria-checked"),
    ).toBe("false");
  });
});
