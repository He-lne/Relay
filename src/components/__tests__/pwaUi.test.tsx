// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  snapshot: { status: "ready", escalated: false, deferred: false } as {
    status: "idle" | "ready" | "required";
    escalated: boolean;
    deferred: boolean;
  },
  structure: vi.fn(),
  list: vi.fn(),
}));
vi.mock("../../lib/swUpdate", () => ({
  applyUpdate: vi.fn(),
  subscribeUpdate: () => () => {},
  updateSnapshot: () => h.snapshot,
}));
vi.mock("../../lib/guilds/guildApi", () => ({ guildApi: { list: h.list, structure: h.structure } }));
vi.mock("../../lib/guilds/guildDraftsStore", () => ({ saveGuildDraft: vi.fn() }));
vi.mock("../../lib/share", () => ({
  readShare: async () => ({ id: "s", createdAt: Date.now(), title: "T", text: "hello", url: "", files: [] }),
  discardShare: async () => {},
  shareDraft: () => "hello",
}));

import { loadPwaStrings } from "../../i18n/pwaStrings";
import { reportMissingDeepLink } from "../../lib/deepLink";
import { DeepLinkNotice } from "../DeepLinkNotice";
import { PendingStatus } from "../guilds/OfflineBanner";
import { SharePicker } from "../SharePicker";
import { UpdateToast } from "../UpdateToast";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
beforeEach(async () => {
  await loadPwaStrings();
  host = document.createElement("div");
  host.id = "root";
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});
const render = (node: Parameters<Root["render"]>[0]) => act(async () => root.render(node));
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const byText = (re: RegExp) => [...document.querySelectorAll("button")].find((b) => re.test(b.textContent ?? ""));

describe("update screen", () => {
  it("blocks the app (inert root, focused dialog) when an update is required", async () => {
    h.snapshot = { status: "required", escalated: false, deferred: false };
    await render(createElement(UpdateToast));
    expect(document.querySelector("[role=alertdialog]")).toBeTruthy();
    expect(host.hasAttribute("inert")).toBe(true);
  });

  it("while a call defers the update it shows a banner and never makes the app inert (hang up stays reachable)", async () => {
    h.snapshot = { status: "required", escalated: false, deferred: true };
    await render(createElement(UpdateToast));
    expect(document.querySelector("[role=alertdialog]")).toBeNull();
    expect(host.hasAttribute("inert")).toBe(false);
    expect(host.textContent).toContain("when your call ends");
  });
});

describe("unsent message", () => {
  it("Delete asks first; Keep returns focus to Delete; confirming deletes once", async () => {
    const onDelete = vi.fn();
    await render(createElement(PendingStatus, { state: "queued", onRetry: vi.fn(), onDelete }));
    await click(host.querySelector("button[aria-label='Delete this unsent message']"));
    expect(onDelete).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Delete this unsent message?");
    expect(document.activeElement?.textContent).toBe("Keep");
    await click(byText(/^Keep$/));
    await act(async () => void (await new Promise((r) => requestAnimationFrame(() => r(0)))));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Delete this unsent message");
    await click(host.querySelector("button[aria-label='Delete this unsent message']"));
    await click(host.querySelector("[data-testid=outbox-delete-confirm]"));
    expect(onDelete).toHaveBeenCalledOnce();
  });
});

describe("share picker", () => {
  const A = { id: "gA", name: "Alpha" };
  const B = { id: "gB", name: "Beta" };
  it("starts on its title, clears the old channels on a server change, and disables Continue while they load", async () => {
    h.list.mockResolvedValue([A, B]);
    let finishB: (v: unknown) => void = () => {};
    h.structure.mockImplementation((id: string) =>
      id === "gA"
        ? Promise.resolve({ channels: [{ id: "cA", name: "general-a", type: "text" }] })
        : new Promise((r) => (finishB = r)),
    );
    await render(createElement(SharePicker, { shareId: "s", onDone: vi.fn() }));
    await vi.waitFor(() => expect(host.textContent).toContain("general-a"));
    expect(document.activeElement?.tagName).toBe("H2");
    const cont = () => byText(/^Continue$/) as HTMLButtonElement;
    expect(cont().disabled).toBe(false);

    const select = document.querySelectorAll("select")[0] as HTMLSelectElement;
    await act(async () => {
      select.value = "gB";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.textContent).not.toContain("general-a"); // stale channel gone at once
    expect(cont().disabled).toBe(true);
    expect((document.querySelectorAll("select")[1] as HTMLSelectElement).disabled).toBe(true);
    await act(async () => finishB({ channels: [{ id: "cB", name: "general-b", type: "text" }] }));
    expect(cont().disabled).toBe(false);
  });

  it("offers Retry when the servers cannot be loaded, and says so when a server has no text channels", async () => {
    h.list.mockRejectedValueOnce(new Error("offline")).mockResolvedValue([A]);
    h.structure.mockResolvedValue({ channels: [{ id: "v", name: "voice", type: "voice" }] });
    await render(createElement(SharePicker, { shareId: "s", onDone: vi.fn() }));
    await vi.waitFor(() => expect(byText(/Try again/)).toBeTruthy());
    expect(host.textContent).not.toContain("Join a server");
    await click(byText(/Try again/));
    await vi.waitFor(() => expect(document.body.textContent).toContain("no text channels"));
    expect((byText(/^Continue$/) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("deep link that leads nowhere", () => {
  it("shows a notice and moves focus to its button", async () => {
    await render(createElement(DeepLinkNotice));
    expect(document.querySelector("[role=alert]")).toBeNull();
    await act(async () => reportMissingDeepLink());
    expect(document.querySelector("[role=alert]")?.textContent).toContain("isn't available");
    expect(document.activeElement?.textContent).toBe("Dismiss");
  });
});
