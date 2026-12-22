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
    sendTyping: vi.fn(),
    loadOlder: vi.fn(async () => false),
    editMessage: vi.fn(async () => {}),
    deleteMessage: vi.fn(async () => {}),
    toggleReaction: vi.fn(async () => {}),
    setPinned: vi.fn(async () => {}),
    togglePin: vi.fn(async () => {}),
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
    sendTyping: h.sendTyping,
    loadOlder: h.loadOlder,
    editMessage: h.editMessage,
    deleteMessage: h.deleteMessage,
    toggleReaction: h.toggleReaction,
    setPinned: h.setPinned,
    togglePin: h.togglePin,
    loadPins: vi.fn(async () => {}),
    useGuilds: (sel: (s: unknown) => unknown) => useSyncExternalStore(h.sub, () => sel(h.get())),
  };
});

import { ChannelView } from "../ChannelView";

const base = (over: Record<string, unknown> = {}) => ({
  activeChannel: "c1",
  structure: {
    me: { perms: P.view | P.send, roleIds: [], isOwner: false },
    channels: [{ id: "c1", name: "general", topic: "Hello topic", type: "text" }],
  },
  users: {
    u1: { id: "u1", username: "ann", displayName: "Ann" },
    "22222222-2222-2222-2222-222222222222": {
      id: "22222222-2222-2222-2222-222222222222",
      username: "bob",
      displayName: "Bob",
    },
  },
  meId: "u1",
  pins: {},
  messages: { c1: [] },
  waitingForKeys: {},
  typing: {},
  ...over,
});
const msg = (id: number, text: string | null) => ({
  id,
  channelId: "c1",
  authorId: "u1",
  text,
  createdAt: Date.now(),
  editedAt: null,
  replyTo: null,
  reactions: {},
  clientId: "k" + id,
});
const type = async (ta: HTMLTextAreaElement, v: string) => {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(ta, v);
    ta.setSelectionRange(v.length, v.length);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const key = (el: Element, k: string) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
const btn = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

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
  h.sendMessage.mockClear();
  h.editMessage.mockClear();
});
afterEach(() => act(() => root.unmount()));
const mount = (s: Record<string, unknown>) => {
  h.set(s);
  act(() => root.render(<ChannelView onBack={() => {}} />));
};

describe("ChannelView", () => {
  it("shows the waiting state and disables the composer", () => {
    mount(base({ waitingForKeys: { c1: true } }));
    expect(host.textContent).toContain("Waiting for keys");
    expect(host.querySelector("textarea")!.disabled).toBe(true);
  });

  it("renders a placeholder for messages without text and safe text for the rest", () => {
    mount(base({ messages: { c1: [msg(1, null), msg(2, "<b>hi</b>")] } }));
    expect(host.querySelector("[data-undecryptable]")!.textContent).toContain("Can't decrypt");
    expect(host.innerHTML).toContain("&lt;b&gt;hi&lt;/b&gt;");
    expect(host.querySelector("article b")).toBeNull();
    expect(host.textContent).toContain("Ann");
  });

  it("sends on Enter and keeps focus on the composer", async () => {
    mount(base());
    const ta = host.querySelector("textarea")!;
    ta.focus();
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(ta, "hello");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(h.sendMessage).toHaveBeenCalledWith("c1", "hello", null, { users: [], roles: [], everyone: false });
    expect(document.activeElement).toBe(ta);
  });

  it("does not send on Shift+Enter", async () => {
    mount(base());
    const ta = host.querySelector("textarea")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(ta, "a");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it("converts a picked @name into a token and sends mention metadata", async () => {
    mount(base());
    const ta = host.querySelector("textarea")!;
    await type(ta, "hey @bo");
    expect(host.querySelector("[role=listbox]")).not.toBeNull();
    await key(ta, "Enter");
    expect(ta.value).toBe("hey @Bob ");
    await type(ta, "hey @Bob  hi");
    await key(ta, "Enter");
    expect(h.sendMessage).toHaveBeenCalledWith("c1", "hey <@22222222-2222-2222-2222-222222222222>  hi", null, {
      users: ["22222222-2222-2222-2222-222222222222"],
      roles: [],
      everyone: false,
    });
  });

  it("only offers @everyone with the mentionAll permission and asks before sending it", async () => {
    mount(base());
    await type(host.querySelector("textarea")!, "@ev");
    expect(host.querySelector("[role=listbox]")).toBeNull();
    mount(
      base({
        structure: {
          me: { perms: P.view | P.send | P.mentionAll, roleIds: [], isOwner: false },
          channels: [{ id: "c1", name: "general", topic: "", type: "text" }],
        },
      }),
    );
    const ta = host.querySelector("textarea")!;
    await type(ta, "@everyone ping");
    await key(ta, "Escape");
    await key(ta, "Enter");
    expect(h.sendMessage).not.toHaveBeenCalled();
    expect(host.querySelector("[role=alert]")!.textContent).toContain("#general");
    const sendAnyway = [...host.querySelectorAll("button")].find((b) => b.textContent === "Send")!;
    await act(async () => sendAnyway.click());
    expect(h.sendMessage).toHaveBeenCalledWith("c1", "@everyone ping", null, { users: [], roles: [], everyone: true });
  });

  it("replies: shows the quoted preview, sends replyTo, and cancel clears it", async () => {
    mount(base({ messages: { c1: [msg(5, "original text")] } }));
    await act(async () => btn("Reply").click());
    expect(host.querySelector("form")!.textContent).toContain("Replying to Ann");
    await act(async () => btn("Cancel reply").click());
    expect(host.querySelector("form")!.textContent).not.toContain("Replying to");
    await act(async () => btn("Reply").click());
    const ta = host.querySelector("textarea[aria-label^='Message']")! as HTMLTextAreaElement;
    await type(ta, "answer");
    await key(ta, "Enter");
    expect(h.sendMessage).toHaveBeenCalledWith("c1", "answer", 5, expect.anything());
  });

  it("shows the quoted header on a reply", () => {
    mount(base({ messages: { c1: [msg(5, "original text"), { ...msg(6, "re"), replyTo: 5 }] } }));
    expect(host.textContent).toContain("original text");
    expect(host.querySelector('button[aria-label="Jump to the original message"]')).not.toBeNull();
  });

  it("edits own message: Enter saves, Esc cancels", async () => {
    mount(base({ messages: { c1: [msg(5, "old")] } }));
    await act(async () => btn("More actions").click());
    await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Edit")!.click());
    let box = host.querySelector<HTMLTextAreaElement>("textarea[aria-label='Edit message']")!;
    expect(box.value).toBe("old");
    await key(box, "Escape");
    expect(host.querySelector("textarea[aria-label='Edit message']")).toBeNull();
    expect(h.editMessage).not.toHaveBeenCalled();
    await act(async () => btn("More actions").click());
    await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Edit")!.click());
    box = host.querySelector<HTMLTextAreaElement>("textarea[aria-label='Edit message']")!;
    await type(box, "new");
    await key(box, "Enter");
    expect(h.editMessage).toHaveBeenCalledWith("c1", 5, "new");
  });

  it("hides edit on other people's messages and delete without permission", async () => {
    mount(base({ meId: "someone", messages: { c1: [msg(5, "x")] } }));
    await act(async () => btn("More actions").click());
    const labels = [...host.querySelectorAll("ul button")].map((b) => b.textContent);
    expect(labels).toEqual(["Copy text"]);
  });

  it("toggles a reaction with aria-pressed", async () => {
    mount(
      base({
        structure: {
          me: { perms: P.view | P.send | P.react, roleIds: [], isOwner: false },
          channels: [{ id: "c1", name: "general", topic: "", type: "text" }],
        },
        messages: { c1: [{ ...msg(5, "x"), reactions: { "👍": ["u1"] } }] },
      }),
    );
    const chip = host.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    await act(async () => chip.click());
    expect(h.toggleReaction).toHaveBeenCalledWith("c1", 5, "👍");
  });
});
