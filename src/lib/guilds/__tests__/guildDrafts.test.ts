import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearGuildDrafts, createDraftSaver, loadGuildDraft, saveGuildDraft } from "../guildDraftsStore";

describe("guild drafts", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("keys by guild and channel", () => {
    saveGuildDraft("g1", "c", "one");
    saveGuildDraft("g2", "c", "two");
    expect(loadGuildDraft("g1", "c")).toBe("one");
    expect(loadGuildDraft("g2", "c")).toBe("two");
    saveGuildDraft("g1", "c", "");
    expect(loadGuildDraft("g1", "c")).toBe("");
    expect(loadGuildDraft("g2", "c")).toBe("two");
  });
  it("drops blank drafts and clears everything", () => {
    saveGuildDraft("g", "c", "   ");
    expect(localStorage.length).toBe(0);
    saveGuildDraft("g", "c", "x");
    clearGuildDrafts();
    expect(loadGuildDraft("g", "c")).toBe("");
  });
  it("debounces and flushes", () => {
    const s = createDraftSaver("g", "c", 400);
    s.set("a");
    s.set("ab");
    vi.advanceTimersByTime(399);
    expect(loadGuildDraft("g", "c")).toBe("");
    vi.advanceTimersByTime(1);
    expect(loadGuildDraft("g", "c")).toBe("ab");
    s.set("abc");
    s.flush();
    expect(loadGuildDraft("g", "c")).toBe("abc");
  });
});

describe("guild drafts with an app passcode", () => {
  it("are kept in memory only: nothing reaches localStorage, and old disk drafts are wiped", async () => {
    const seal = await import("../../offline/seal");
    localStorage.clear();
    saveGuildDraft("g1", "c", "before the passcode");
    expect(localStorage.getItem("relay:guild-drafts:v1")).toContain("before the passcode");
    seal.installSealKey(await seal.deriveSealKey("1234"));
    try {
      saveGuildDraft("g1", "c2", "secret draft");
      expect(loadGuildDraft("g1", "c2")).toBe("secret draft");
      expect(localStorage.getItem("relay:guild-drafts:v1")).toBeNull();
      saveGuildDraft("g1", "c2", "");
      expect(loadGuildDraft("g1", "c2")).toBe("");
    } finally {
      seal.dropSealKey();
      clearGuildDrafts();
    }
  });
});
