// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AUTOMOD, type AutomodConfig } from "../../../../shared/automod";
import { P } from "../../../../shared/permissions";
import { registerStrings } from "../../../i18n/core";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => {
  let state: Record<string, unknown> = {};
  const listeners = new Set<() => void>();
  return {
    api: {
      report: vi.fn(async () => ({ id: 1 })),
      inviteState: vi.fn(),
      createInvite: vi.fn(async () => ({ code: "abcdefghij", expiresAt: 1, maxUses: 25 })),
      revokeInvite: vi.fn(async () => ({ ok: true })),
      revokeAllInvites: vi.fn(async () => ({ revoked: 2 })),
      pauseInvites: vi.fn(async () => ({ paused: true })),
      setAutomod: vi.fn(async (_g: string, c: unknown) => c),
      editChannel: vi.fn(async () => ({ ok: true })),
      setServerSettings: vi.fn(async () => ({})),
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

import { settingsStore } from "../../../lib/settingsStore";
import { AutomodGate } from "../mod/AutomodGate";
import AutomodSettings from "../mod/AutomodSettings";
import { InviteManager } from "../mod/InviteManager";
import SlowmodePicker from "../mod/SlowmodePicker";

const rules = (over: Partial<AutomodConfig> = {}): AutomodConfig => ({
  ...DEFAULT_AUTOMOD,
  words: ["badword"],
  ...over,
});
const state = (automod: AutomodConfig | null, over: Record<string, unknown> = {}) => ({
  activeGuild: "g1",
  meId: "me",
  members: [{ userId: "author", roleIds: [] }],
  structure: {
    me: { perms: P.view | P.send, roleIds: [] },
    automod,
    roles: [{ id: "r1", name: "Helpers", position: 1, color: null, perms: 0 }],
    channels: [{ id: "c1", name: "general", type: "text", slowMode: 15 }],
  },
  ...over,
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
  localStorage.clear();
});
const mount = async (el: React.ReactNode, s: Record<string, unknown>) => {
  h.set(s);
  await act(async () => root.render(el));
};
const button = (text: string) =>
  [...document.body.querySelectorAll("button")].find(
    (b) => (b.textContent ?? "").trim() === text || b.getAttribute("aria-label") === text,
  )!;
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const gate = (text: string, authorId = "author", createdAt = Date.now()) => (
  <AutomodGate text={text} authorId={authorId} channelId="c1" messageId={5} createdAt={createdAt}>
    <p id="content">{text}</p>
  </AutomodGate>
);

describe("AutomodGate (receivers)", () => {
  it("collapses a match behind a Show button and reveals it on request", async () => {
    await mount(gate("you badword"), state(rules()));
    expect(document.querySelector("#content")).toBeNull();
    expect(document.querySelector("[data-automod-hidden]")).not.toBeNull();
    await click(button("Show"));
    expect(document.querySelector("#content")?.textContent).toBe("you badword");
  });

  it("shows clean messages, your own messages, exempt authors and 'block only' servers as they are", async () => {
    await mount(gate("all fine"), state(rules()));
    expect(document.querySelector("#content")).not.toBeNull();
    await mount(gate("badword", "me"), state(rules()));
    expect(document.querySelector("#content")).not.toBeNull();
    await mount(
      gate("badword"),
      state(rules({ exemptRoles: ["r1"] }), { members: [{ userId: "author", roleIds: ["r1"] }] }),
    );
    expect(document.querySelector("#content")).not.toBeNull();
    await mount(gate("badword"), state(rules({ client: "block" })));
    expect(document.querySelector("#content")).not.toBeNull();
  });

  it("the automodHideMatches setting turns collapsing off", async () => {
    await act(async () => void settingsStore().set("user", "automodHideMatches", false));
    await mount(gate("badword"), state(rules()));
    expect(document.querySelector("#content")).not.toBeNull();
  });

  it("a moderator's client files one automod report for a fresh match, never for old ones or when autoReport is off", async () => {
    const mod = { me: { perms: P.view | P.manageMessages, roleIds: [] } };
    const on = (over: Partial<AutomodConfig>) =>
      state(rules(over), { structure: { ...state(rules(over)).structure, ...mod } });
    await mount(gate("badword", "author", Date.now() - 3_600_000), on({ autoReport: true }));
    expect(h.api.report).not.toHaveBeenCalled();
    await mount(gate("badword"), on({ autoReport: false }));
    expect(h.api.report).not.toHaveBeenCalled();
    await mount(gate("badword"), on({ autoReport: true }));
    expect(h.api.report).toHaveBeenCalledWith("g1", "c1", 5, { reason: "automod" });
    await mount(gate("badword "), on({ autoReport: true }));
    expect(h.api.report).toHaveBeenCalledTimes(1);
  });
});

describe("InviteManager", () => {
  const invites = [
    { code: "mineinvite", createdBy: "me", creator: "me", expiresAt: Date.now() + 1e7, maxUses: 5, uses: 1 },
    { code: "otherinvit", createdBy: "u2", creator: "bob", expiresAt: Date.now() + 1e7, maxUses: 5, uses: 0 },
  ];
  const as = (perms: number, list = invites, canManage = false, paused = false) => {
    h.api.inviteState.mockResolvedValue({ invites: list, paused, canManage });
    return state(null, { structure: { ...state(null).structure, me: { perms, roleIds: [] } } });
  };

  it("a plain inviter may revoke only their own invites and sees no manager controls", async () => {
    await mount(<InviteManager onClose={() => {}} />, as(P.view | P.invite, invites));
    await act(async () => {});
    expect(document.body.textContent).toContain("You see only your own invites.");
    expect(document.body.querySelectorAll('button[aria-label^="Revoke invite"]').length).toBe(1);
    expect(document.body.textContent).not.toContain("Pause invites");
  });

  it("a manager sees creator names, revokes anyone's, revokes all and pauses", async () => {
    await mount(<InviteManager onClose={() => {}} />, as(P.view | P.manageInvites, invites, true));
    await act(async () => {});
    expect(document.body.textContent).toContain("by bob");
    expect(document.body.querySelectorAll('button[aria-label^="Revoke invite"]').length).toBe(2);
    await click(document.body.querySelector('input[type="checkbox"]')!);
    expect(h.api.pauseInvites).toHaveBeenCalledWith("g1", true);
    await click(button("Revoke all invites"));
    const confirm = [...document.body.querySelectorAll("button")]
      .filter((b) => b.textContent?.trim() === "Revoke all invites")
      .pop()!;
    await click(confirm);
    expect(h.api.revokeAllInvites).toHaveBeenCalledWith("g1");
  });

  it("a paused server disables creating and says so", async () => {
    await mount(<InviteManager onClose={() => {}} />, as(P.view | P.invite, [], false, true));
    await act(async () => {});
    expect(document.body.textContent).toContain("Invites are paused.");
    expect(button("Create invite link").hasAttribute("disabled")).toBe(true);
  });
});

describe("AutomodSettings", () => {
  it("saves a validated config built from the form, and explains the two layers", async () => {
    await mount(<AutomodSettings />, state(null));
    expect(document.body.textContent).toContain("Enforced by the server");
    expect(document.body.textContent).toContain("advisory");
    const area = document.querySelector<HTMLTextAreaElement>("#am-words")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "spam*\n\n bad ");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Save rules"));
    const sent = h.api.setAutomod.mock.calls[0][1] as AutomodConfig;
    expect(sent.words).toEqual(["spam*", "bad"]);
    expect(h.refreshStructure).toHaveBeenCalled();
  });

  it("refuses more than 100 entries before calling the server", async () => {
    await mount(<AutomodSettings />, state(null));
    const area = document.querySelector<HTMLTextAreaElement>("#am-words")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        area,
        Array.from({ length: 101 }, (_, i) => "w" + i).join("\n"),
      );
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Save rules"));
    expect(h.api.setAutomod).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("at most 100");
  });
});

describe("SlowmodePicker", () => {
  it("shows the current preset and sets another with one tap", async () => {
    await mount(<SlowmodePicker channelId="c1" />, state(null));
    const radio = (label: string) =>
      [...document.body.querySelectorAll("label")]
        .find((l) => l.textContent?.trim() === label)!
        .querySelector("input")!;
    expect(radio("15 seconds").checked).toBe(true);
    await click(radio("1 minute"));
    expect(h.api.editChannel).toHaveBeenCalledWith("g1", "c1", { slowMode: 60 });
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Saved");
  });
});
