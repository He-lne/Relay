import { describe, expect, it } from "vitest";
import { bannerKind, countVisit, isIosSafari, snoozeUntil, type KV } from "../pwaInstall";

const mem = (): KV & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
};
const DAY = 86_400_000;
const base = { visits: 2, snoozedUntil: 0, now: 1_000_000, standalone: false, ios: false, canPrompt: true };

describe("countVisit", () => {
  it("counts one visit per browser session, not per reload", () => {
    const local = mem();
    const session = mem();
    expect(countVisit(local, session)).toBe(1);
    expect(countVisit(local, session)).toBe(1);
    expect(countVisit(local, mem())).toBe(2);
  });
});

describe("bannerKind", () => {
  it("shows the install prompt banner from the second visit when the browser offers it", () => {
    expect(bannerKind(base)).toBe("prompt");
  });
  it("never shows on the first visit", () => {
    expect(bannerKind({ ...base, visits: 1 })).toBeNull();
  });
  it("is hidden when already installed (standalone)", () => {
    expect(bannerKind({ ...base, standalone: true })).toBeNull();
  });
  it("respects the 30-day snooze", () => {
    expect(bannerKind({ ...base, snoozedUntil: base.now + 1 })).toBeNull();
    expect(bannerKind({ ...base, snoozedUntil: base.now - 1 })).toBe("prompt");
    expect(snoozeUntil(base.now)).toBe(base.now + 30 * DAY);
  });
  it("gives iOS Safari the Share > Add to Home Screen instructions instead of a prompt", () => {
    expect(bannerKind({ ...base, ios: true, canPrompt: false })).toBe("ios");
  });
  it("shows nothing when the browser cannot install and it is not iOS", () => {
    expect(bannerKind({ ...base, canPrompt: false })).toBeNull();
  });
});

describe("isIosSafari", () => {
  const safari =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1";
  it("detects iPhone and iPad Safari but not Chrome on iOS or Android", () => {
    expect(isIosSafari(safari, 5)).toBe(true);
    expect(isIosSafari(safari.replace("iPhone", "iPad"), 5)).toBe(true);
    expect(
      isIosSafari("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17 Safari/605.1.15", 5),
    ).toBe(true);
    expect(isIosSafari(safari + " CriOS/120", 5)).toBe(false);
    expect(isIosSafari("Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36", 5)).toBe(false);
  });
});
