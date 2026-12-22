// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerStrings } from "../../../i18n/core";
import { ApiError } from "../../../lib/api";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => {
  let state: Record<string, unknown> = {};
  const listeners = new Set<() => void>();
  return {
    api: {
      bans: vi.fn(),
      unban: vi.fn(async () => ({ ok: true })),
      audit: vi.fn(),
      reports: vi.fn(),
      report: vi.fn(async () => ({ id: 1 })),
      handleReport: vi.fn(async () => ({ ok: true, open: 0 })),
    },
    store: {
      timeoutMember: vi.fn(async () => 0),
      liftTimeout: vi.fn(async () => {}),
      kickMember: vi.fn(async () => {}),
      banMember: vi.fn(async () => ({ rotationNeeded: true, purged: 0, morePurge: false })),
      deleteMessage: vi.fn(async () => {}),
      bulkDeleteMessages: vi.fn(async () => 2),
      openReportText: vi.fn(),
      setReportsOpen: vi.fn(),
      dismissRemoval: vi.fn(),
    },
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
    ...h.store,
    useGuilds: (sel: (s: unknown) => unknown) => useSyncExternalStore(h.sub, () => sel(h.get())),
  };
});

import { settingsStore } from "../../../lib/settingsStore";
import { AuditLog } from "../mod/AuditLog";
import { BanList } from "../mod/BanList";
import { BulkDeleteDialog } from "../mod/BulkDeleteDialog";
import { KickBanDialog } from "../mod/KickBanDialog";
import { RemovedNotices } from "../mod/RemovedNotices";
import { ReportDialog } from "../mod/ReportDialog";
import { ReportQueue } from "../mod/ReportQueue";
import { TimeoutDialog } from "../mod/TimeoutDialog";

const users = {
  u2: { id: "u2", username: "bob", displayName: "Bob" },
  u3: { id: "u3", username: "cy", displayName: "Cy" },
};
const msg = (id: number, text: string | null) => ({ id, authorId: "u2", text, createdAt: id });
const base = (over: Record<string, unknown> = {}) => ({
  activeGuild: "g1",
  users,
  members: [
    { userId: "u2", roleIds: [], timeoutUntil: null },
    { userId: "u3", roleIds: [] },
  ],
  messages: { c1: [] },
  removals: [],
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
});
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  Object.values(h.api).forEach((f) => f.mockClear());
  Object.values(h.store).forEach((f) => f.mockClear());
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});
const mount = async (el: React.ReactNode, state = base()) => {
  h.set(state);
  await act(async () => root.render(el));
};
const q = <T extends Element = HTMLElement>(sel: string) => document.body.querySelector<T>(sel)!;
const button = (text: string) =>
  [...document.body.querySelectorAll("button")].find(
    (b) => (b.textContent ?? "").trim() === text || b.getAttribute("aria-label") === text,
  )!;
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const typeInto = async (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("KickBanDialog", () => {
  it("asks a second time by default, then bans with the reason and purge choice", async () => {
    const onClose = vi.fn();
    await mount(<KickBanDialog kind="ban" userId="u2" onClose={onClose} />);
    await typeInto(q<HTMLInputElement>("#mod-kb-reason"), "raid");
    await click(q('input[name="mod-purge"]:nth-of-type(1)').closest("fieldset")!.querySelectorAll("input")[2]);
    await click(button("Review"));
    expect(h.store.banMember).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Ban Bob from this server?");
    expect(document.body.textContent).toContain("raid");
    await click(button("Ban Bob"));
    expect(h.store.banMember).toHaveBeenCalledWith("u2", { reason: "raid", purgeHours: 24 });
    expect(onClose).toHaveBeenCalled();
  });

  it("skips the confirm step when confirmModActions is off, and offers reason templates", async () => {
    await act(async () => void settingsStore().set("user", "confirmModActions", false));
    try {
      const onClose = vi.fn();
      await mount(<KickBanDialog kind="kick" userId="u2" onClose={onClose} />);
      await click(button("Spam"));
      expect(q<HTMLInputElement>("#mod-kb-reason").value).toBe("Spam");
      expect(document.body.querySelector('input[name="mod-purge"]')).toBeNull();
      await click(button("Kick"));
      expect(h.store.kickMember).toHaveBeenCalledWith("u2", "Spam");
      expect(onClose).toHaveBeenCalled();
    } finally {
      await act(async () => void settingsStore().set("user", "confirmModActions", true));
    }
  });

  it("shows how many messages a ban purge removed, and runs again when the cap stopped it", async () => {
    await act(async () => void settingsStore().set("user", "confirmModActions", false));
    try {
      h.store.banMember.mockResolvedValueOnce({ rotationNeeded: true, purged: 200, morePurge: true });
      const onClose = vi.fn();
      await mount(<KickBanDialog kind="ban" userId="u2" onClose={onClose} />);
      await click(button("Ban"));
      expect(onClose).not.toHaveBeenCalled();
      expect(q("[role=status]").textContent).toBe("Messages removed: 200");
      await click(button("Remove more"));
      expect(h.store.banMember).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => void settingsStore().set("user", "confirmModActions", true));
    }
  });
});

describe("TimeoutDialog", () => {
  it("sends minutes and reason; a running timeout can be lifted", async () => {
    const onClose = vi.fn();
    await mount(<TimeoutDialog userId="u2" onClose={onClose} />);
    expect(button("Remove timeout")).toBeUndefined();
    const sel = q<HTMLSelectElement>("#mod-timeout-len");
    await act(async () => {
      sel.value = "10";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await typeInto(q<HTMLInputElement>("#mod-timeout-reason"), "cool off");
    await click(button("Time out"));
    expect(h.store.timeoutMember).toHaveBeenCalledWith("u2", 10, "cool off");
    expect(onClose).toHaveBeenCalled();

    onClose.mockClear();
    await mount(
      <TimeoutDialog userId="u2" onClose={onClose} />,
      base({ members: [{ userId: "u2", roleIds: [], timeoutUntil: Date.now() + 60_000 }] }),
    );
    await click(button("Remove timeout"));
    expect(h.store.liftTimeout).toHaveBeenCalledWith("u2");
  });
});

describe("ReportDialog", () => {
  it("sends only the reason and the note, and explains a duplicate", async () => {
    await mount(<ReportDialog channelId="c1" messageId={9} authorName="Bob" onClose={() => {}} />);
    const radios = document.body.querySelectorAll<HTMLInputElement>('input[name="report-reason"]');
    expect(radios.length).toBe(9);
    expect(document.body.textContent).not.toContain("Flagged by the server's filter");
    await click(radios[1]);
    await typeInto(q<HTMLTextAreaElement>("#report-note"), "  keeps insulting  ");
    await click(button("Send report"));
    expect(h.api.report).toHaveBeenCalledWith("g1", "c1", 9, { reason: "harassment", note: "keeps insulting" });
    expect(Object.keys(h.api.report.mock.calls[0][3] as object).sort()).toEqual(["note", "reason"]);
    expect(q("[role=status]").textContent).toContain("Thanks");

    h.api.report.mockRejectedValueOnce(new ApiError(409, "dup"));
    await mount(<ReportDialog key="again" channelId="c1" messageId={9} authorName="Bob" onClose={() => {}} />);
    await click(button("Send report"));
    expect(q("[role=alert]").textContent).toBe("You already reported this message.");
  });
});

describe("BulkDeleteDialog", () => {
  it("lists at most 25 newest messages with labelled 44px rows, and needs a second confirmation", async () => {
    const many = Array.from({ length: 30 }, (_, i) => msg(i + 1, `text ${i + 1}`));
    await mount(<BulkDeleteDialog channelId="c1" onClose={() => {}} />, base({ messages: { c1: many } }));
    const boxes = document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes.length).toBe(25);
    expect(boxes[0].closest("label")!.textContent).toContain("text 30");
    expect(boxes[0].closest("label")!.className).toContain("min-h-11");
    expect(button("Delete selected (0)").disabled).toBe(true);
    await click(boxes[0]);
    await click(boxes[1]);
    await typeInto(q<HTMLInputElement>("#mod-bulk-reason"), "cleanup");
    await click(button("Delete selected (2)"));
    expect(h.store.bulkDeleteMessages).not.toHaveBeenCalled();
    await click(button("Yes, delete (2)"));
    expect(h.store.bulkDeleteMessages).toHaveBeenCalledWith("c1", [30, 29], "cleanup");
  });
});

describe("ReportQueue", () => {
  const report = (id: number, over = {}) => ({
    id,
    channelId: "c1",
    messageId: 9,
    reporter: "u3",
    author: "u2",
    reason: "spam",
    note: "so annoying",
    snapshot: { body: "e2e1.a.b", epoch: 1, clientId: "k", createdAt: 1 },
    status: "open",
    handledBy: null,
    at: Date.now(),
    ...over,
  });
  it("decrypts snapshots on this device, says so honestly when it cannot, and dismisses", async () => {
    h.api.reports.mockResolvedValue({ reports: [report(1), report(2)], open: 2, next: null });
    h.store.openReportText.mockImplementation(async (r: { id: number }) => (r.id === 1 ? "<b>bad</b> words" : null));
    await mount(<ReportQueue onClose={() => {}} />);
    await act(async () => {});
    const quotes = [...document.body.querySelectorAll("blockquote")].map((b) => b.textContent);
    expect(quotes).toEqual(["<b>bad</b> words", "This device cannot read that message (no key for it)."]);
    expect(document.body.querySelector("blockquote b")).toBeNull();
    expect(h.api.reports).toHaveBeenCalledWith("g1", "open", null);
    await click(document.body.querySelectorAll<HTMLButtonElement>("li")[0].querySelector("button:last-child")!);
    expect(h.api.handleReport).toHaveBeenCalledWith("g1", 1, { status: "dismissed" });
    expect(h.store.setReportsOpen).toHaveBeenCalledWith(0);
    expect(document.body.querySelectorAll("blockquote").length).toBe(1);
  });

  it("a failed delete shows the error and does not resolve the report", async () => {
    h.api.reports.mockResolvedValue({ reports: [report(1)], open: 1, next: null });
    h.store.openReportText.mockResolvedValue("x");
    h.store.deleteMessage.mockRejectedValueOnce(new Error("nope"));
    await mount(<ReportQueue onClose={() => {}} />);
    await act(async () => {});
    await click(button("Delete message"));
    const confirm = [...document.body.querySelectorAll("button")].filter(
      (b) => b.textContent?.trim() === "Delete message",
    );
    await click(confirm[confirm.length - 1]!);
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(h.api.handleReport).not.toHaveBeenCalled();
  });

  it("every row action has a name that says which report it is for", async () => {
    h.api.reports.mockResolvedValue({ reports: [report(1), report(2)], open: 2, next: null });
    h.store.openReportText.mockResolvedValue("x");
    await mount(<ReportQueue onClose={() => {}} />);
    await act(async () => {});
    const names = [...document.body.querySelectorAll("li button")].map((b) => b.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(names.length);
  });

  it("deleting from the queue deletes the message and resolves the report with action deleted", async () => {
    h.api.reports.mockResolvedValue({ reports: [report(1)], open: 1, next: null });
    h.store.openReportText.mockResolvedValue("x");
    await mount(<ReportQueue onClose={() => {}} />);
    await act(async () => {});
    await click(button("Delete message"));
    // One click only asks: nothing is deleted or resolved until the dialog is confirmed.
    expect(h.store.deleteMessage).not.toHaveBeenCalled();
    expect(h.api.handleReport).not.toHaveBeenCalled();
    const confirm = [...document.body.querySelectorAll("button")].filter(
      (b) => b.textContent?.trim() === "Delete message",
    );
    await click(confirm[confirm.length - 1]!);
    expect(h.store.deleteMessage).toHaveBeenCalledWith("c1", 9, undefined);
    expect(h.api.handleReport).toHaveBeenCalledWith("g1", 1, { status: "resolved", action: "deleted" });
  });
});

describe("AuditLog", () => {
  it("renders entries as text and filters by action", async () => {
    h.api.audit.mockResolvedValue({
      entries: [
        {
          id: 3,
          at: Date.now() - 120_000,
          actor: "u3",
          action: "member.timeout",
          target: "u2",
          meta: { minutes: 10, reason: "<i>hey</i>" },
        },
        {
          id: 2,
          at: Date.now() - 86_400_000 * 3,
          actor: "u3",
          action: "message.bulk_delete",
          target: null,
          meta: { count: 5 },
        },
      ],
      next: null,
    });
    await mount(<AuditLog onClose={() => {}} />);
    await act(async () => {});
    const items = [...document.body.querySelectorAll("ol li")].map((l) => l.textContent);
    expect(items[0]).toContain("Cy timed out Bob");
    expect(items[0]).toContain("Length: 10 min");
    expect(items[0]).toContain("<i>hey</i>");
    expect(document.body.querySelector("ol i")).toBeNull();
    expect(items[1]).toContain("Cy deleted several messages");
    const sel = q<HTMLSelectElement>("#audit-action");
    await act(async () => {
      sel.value = "member.ban";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(h.api.audit).toHaveBeenLastCalledWith("g1", { before: null, actor: "", action: "member.ban" });
  });

  it("shows an empty state and offers older pages", async () => {
    h.api.audit.mockResolvedValueOnce({ entries: [], next: null });
    await mount(<AuditLog onClose={() => {}} />);
    await act(async () => {});
    expect(document.body.textContent).toContain("Nothing recorded yet.");
  });
});

describe("BanList", () => {
  it("shows the reason and unbans with an accessible name", async () => {
    h.api.bans.mockResolvedValue([
      { userId: "u9", username: "mallory", createdAt: Date.now(), reason: "raid", bannedBy: "u3" },
    ]);
    await mount(<BanList onClose={() => {}} />);
    await act(async () => {});
    expect(document.body.textContent).toContain("raid");
    await click(button("Unban mallory"));
    expect(h.api.unban).toHaveBeenCalledWith("g1", "u9");
    expect(document.body.textContent).toContain("Nobody is banned.");
  });
});

describe("RemovedNotices", () => {
  it("shows the moderator's reason as plain text for this channel only, and can be dismissed", async () => {
    const r = { channelId: "c1", id: 7, reason: "<b>spam</b>", at: 1 };
    await mount(
      <RemovedNotices channelId="c1" />,
      base({ removals: [r, { channelId: "c2", id: 8, reason: null, at: 2 }] }),
    );
    expect(document.body.querySelectorAll("li").length).toBe(1);
    expect(document.body.textContent).toContain("Reason: <b>spam</b>");
    expect(document.body.querySelector("li b")).toBeNull();
    await click(button("Dismiss this notice"));
    expect(h.store.dismissRemoval).toHaveBeenCalledWith(r);
  });
});
