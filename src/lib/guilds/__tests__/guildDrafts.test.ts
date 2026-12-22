import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearGuildDraft,
  clearGuildDrafts,
  createDraftSaver,
  loadGuildDraft,
  saveGuildDraft,
} from "../guildDraftsStore";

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
    clearGuildDraft("g1", "c");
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
