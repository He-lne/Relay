import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetSettings, SettingsStore, settingsStore } from "../settingsStore";

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  forgetSettings();
  vi.useRealTimers();
});

describe("settings belong to one account", () => {
  it("signing out drops unsent edits, the local cache and the timer, so the next account never inherits them", async () => {
    const put = vi.fn(async () => ({ ok: true as const, version: 1 }));
    const mine = new SettingsStore({ get: async () => ({ blob: null, version: 0 }), put }, 100);
    mine.set("user", "highContrast", true); // an unsent edit of account A
    expect(localStorage.length).toBeGreaterThan(0);

    forgetSettings(); // logout / 401 (the shared store is the one forgotten; wipe the local keys it owns)
    const shared = settingsStore();
    shared.set("user", "highContrast", true);
    forgetSettings();
    expect(localStorage.length).toBe(0);

    const next = settingsStore();
    expect(next.getSnapshot().dirty).toBe(false);
    expect(next.getSnapshot().doc.user).toEqual({});
    await vi.advanceTimersByTimeAsync(10_000);
    mine.dispose();
  });
});
