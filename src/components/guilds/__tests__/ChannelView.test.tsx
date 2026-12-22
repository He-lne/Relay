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
  users: { u1: { id: "u1", username: "ann", displayName: "Ann" } },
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
});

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
    expect(h.sendMessage).toHaveBeenCalledWith("c1", "hello");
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
});
