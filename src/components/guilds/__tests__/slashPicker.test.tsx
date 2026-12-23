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
    sendMessage: vi.fn(async () => {}),
    runCommand: vi.fn(() => true),
    get: () => state,
    set(s: Record<string, unknown>) {
      state = s;
      listeners.forEach((l) => l());
    },
    sub: (cb: () => void) => (listeners.add(cb), () => listeners.delete(cb)),
  };
});

vi.mock("../../../lib/guilds/guildStore", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    sendMessage: h.sendMessage,
    sendTyping: vi.fn(),
    runCommand: h.runCommand,
    loadOlder: vi.fn(async () => false),
    editMessage: vi.fn(async () => {}),
    deleteMessage: vi.fn(async () => {}),
    toggleReaction: vi.fn(async () => {}),
    setPinned: vi.fn(async () => {}),
    togglePin: vi.fn(async () => {}),
    loadPins: vi.fn(async () => {}),
    refreshStructure: vi.fn(async () => {}),
    dismissRemoval: vi.fn(),
    dismissBotReply: vi.fn(),
    clearBotNotice: vi.fn(),
    useGuilds: (sel: (s: unknown) => unknown) => useSyncExternalStore(h.sub, () => sel(h.get())),
  };
});

import { ChannelView } from "../ChannelView";
import { settingsStore } from "../../../lib/settingsStore";

const BOTS = [
  {
    id: "bot1",
    name: "Dicey",
    avatarColor: null,
    commands: [
      {
        name: "roll",
        description: "Roll a die",
        options: [{ name: "sides", description: "", type: "int", required: true }],
      },
      { name: "ping", description: "Say pong", options: [] },
    ],
  },
];
const base = (over: Record<string, unknown> = {}, perms = P.view | P.send | P.useCommands) => ({
  activeChannel: "c1",
  structure: {
    me: { perms, roleIds: [], isOwner: false },
    channels: [{ id: "c1", name: "general", topic: "", type: "text" }],
    bots: BOTS,
  },
  users: { u1: { id: "u1", username: "ann", displayName: "Ann" } },
  meId: "u1",
  pins: {},
  messages: { c1: [] },
  waitingForKeys: {},
  typing: {},
  removals: [],
  botReplies: [],
  botNotice: null,
  ...over,
});

const type = async (ta: HTMLTextAreaElement, v: string) => {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(ta, v);
    ta.setSelectionRange(v.length, v.length);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
};
const key = async (el: Element, k: string) => {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
  await flush();
};
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

let host: HTMLDivElement;
let root: Root;
beforeAll(async () => {
  await registerStrings({
    en: () => import("../../../i18n/moderation/en"),
    ar: () => import("../../../i18n/moderation/ar"),
    fr: () => import("../../../i18n/moderation/fr"),
  });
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
  h.sendMessage.mockClear();
  h.runCommand.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  await act(async () => void (await settingsStore().set("user", "commandPickerEnabled", true)));
});
const mount = async (s: Record<string, unknown>) => {
  h.set(s);
  await act(async () => root.render(<ChannelView onBack={() => {}} />));
  await flush();
};
const area = () => host.querySelector("textarea")!;
const options = () => [...host.querySelectorAll('[role="option"]')];

describe("slash command picker", () => {
  it("opens on a slash, filters as you type, and says the command goes unencrypted", async () => {
    await mount(base());
    await type(area(), "/");
    // The command strings load as lazy chunks: wait for them instead of guessing a delay.
    await vi.waitFor(() => expect(host.querySelector('[role="listbox"]')?.getAttribute("aria-label")).toBe("Commands"));
    expect(options().map((o) => o.textContent)).toEqual([
      expect.stringContaining("/roll"),
      expect.stringContaining("/ping"),
    ]);
    expect(host.textContent).toContain("Slash commands send what you type to the bot, unencrypted.");
    await type(area(), "/pi");
    expect(options()).toHaveLength(1);
    expect(options()[0].textContent).toContain("Dicey");
    expect(area().getAttribute("aria-expanded")).toBe("true");
    expect(area().getAttribute("aria-activedescendant")).toBe("slash-list-0");
  });

  it("moves with the arrow keys, completes with Enter or Tab, closes with Escape", async () => {
    await mount(base());
    await type(area(), "/");
    await key(area(), "ArrowDown");
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
    await key(area(), "Enter");
    expect(area().value).toBe("/ping ");
    expect(h.runCommand).not.toHaveBeenCalled();
    expect(h.sendMessage).not.toHaveBeenCalled();
    await type(area(), "/r");
    await key(area(), "Escape");
    expect(options()).toHaveLength(0);
  });

  it("runs a complete command over the socket instead of sending a message", async () => {
    await mount(base());
    await type(area(), "/roll 20");
    expect(host.textContent).toContain("Slash commands send what you type to the bot, unencrypted.");
    await key(area(), "Enter"); // picker is closed once there is an argument
    expect(h.runCommand).toHaveBeenCalledWith("bot1", "c1", "roll", { sides: 20 });
    expect(h.sendMessage).not.toHaveBeenCalled();
    expect(area().value).toBe("");
  });

  it("explains a bad invocation instead of sending it", async () => {
    await mount(base());
    await type(area(), "/roll twenty");
    await key(area(), "Enter");
    expect(h.runCommand).not.toHaveBeenCalled();
    expect(h.sendMessage).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("sides");
  });

  it("an unknown slash word is an ordinary message", async () => {
    await mount(base());
    await type(area(), "/shrug whatever");
    await key(area(), "Enter");
    expect(h.sendMessage).toHaveBeenCalledWith("c1", "/shrug whatever", null, expect.anything());
    expect(h.runCommand).not.toHaveBeenCalled();
  });

  it("does nothing without the useCommands permission", async () => {
    await mount(base({}, P.view | P.send));
    await type(area(), "/");
    expect(options()).toHaveLength(0);
    await type(area(), "/ping");
    await key(area(), "Enter");
    expect(h.runCommand).not.toHaveBeenCalled();
    expect(h.sendMessage).toHaveBeenCalled();
  });

  it("the commandPickerEnabled setting hides the list but typed commands still run", async () => {
    await act(async () => void (await settingsStore().set("user", "commandPickerEnabled", false)));
    await mount(base());
    await type(area(), "/");
    expect(options()).toHaveLength(0);
    await type(area(), "/ping");
    await key(area(), "Enter");
    expect(h.runCommand).toHaveBeenCalledWith("bot1", "c1", "ping", {});
  });

  it("shows a bot's private reply and why a command failed", async () => {
    await mount(
      base({
        botReplies: [
          { id: "i1", botName: "Dicey", command: "roll", channelId: "c1", content: "You rolled **4**", at: 1 },
        ],
        botNotice: { code: "bot_offline", at: 1 },
      }),
    );
    await vi.waitFor(async () => {
      await flush();
      expect(host.textContent).toContain("Dicey answered /roll");
    });
    expect(host.textContent).toContain("Dicey answered /roll. Only you can see this.");
    expect(host.querySelector("strong")?.textContent).toBe("4");
    expect(host.textContent).toContain("That bot is offline right now.");
  });
});

describe("webhook and bot messages", () => {
  const plain = (id: number, authorId: string, name: string, text: string) => ({
    id,
    channelId: "c1",
    authorId,
    text,
    plain: true,
    authorName: name,
    epoch: 0,
    createdAt: Date.now(),
    editedAt: null,
    replyTo: null,
    reactions: {},
    clientId: "n:" + name,
  });
  it("wear a 'not encrypted' badge, show the sender's name, and never ping", async () => {
    await mount(
      base({
        messages: {
          c1: [plain(1, "wh:abc", "Deploys", "ship it @everyone <@u1>"), plain(2, "bot:xyz", "Dicey", "hello")],
        },
      }),
    );
    const badges = [...host.querySelectorAll("[data-plain-badge]")].map((b) => b.textContent);
    expect(badges).toEqual(["Webhook, not encrypted", "Bot, not encrypted"]);
    expect(host.textContent).toContain("Deploys");
    expect(host.querySelector('[data-mention="everyone"]')).toBeNull();
    expect(host.querySelector('[data-mention="user"]')).toBeNull();
    expect(host.querySelector("article button[aria-haspopup]")).toBeNull();
  });
});
