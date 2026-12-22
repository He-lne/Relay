import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liveStatus, MAX_TIMEOUT, nextExpiry, presetExpiry, watchExpiry } from "../profileStatus";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("liveStatus", () => {
  it("hides an expired status and keeps a live or open-ended one", () => {
    const u = { statusText: "Lunch", statusEmoji: "🍕", statusExpiresAt: 1000 };
    expect(liveStatus(u, 999)).toEqual({ text: "Lunch", emoji: "🍕" });
    expect(liveStatus(u, 1000)).toBeNull();
    expect(liveStatus({ ...u, statusExpiresAt: null }, 5e12)).toEqual({ text: "Lunch", emoji: "🍕" });
    expect(liveStatus({ statusText: "", statusEmoji: null }, 1)).toBeNull();
    expect(liveStatus(undefined, 1)).toBeNull();
  });
});

describe("nextExpiry", () => {
  it("picks the earliest future expiry and ignores the rest", () => {
    expect(nextExpiry([null, undefined, 50, 400, 300], 100)).toBe(300);
    expect(nextExpiry([10, 20], 100)).toBeNull();
    expect(nextExpiry([], 100)).toBeNull();
  });
});

describe("watchExpiry (client timeout to the nearest expiry)", () => {
  it("fires once per expiry in order, then stops", () => {
    vi.setSystemTime(0);
    const tick = vi.fn();
    watchExpiry([3000, 1000], tick);
    vi.advanceTimersByTime(999);
    expect(tick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(tick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    expect(tick).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1e9);
    expect(tick).toHaveBeenCalledTimes(2);
  });

  it("cancel stops it", () => {
    vi.setSystemTime(0);
    const tick = vi.fn();
    const cancel = watchExpiry([1000], tick);
    cancel();
    vi.advanceTimersByTime(5000);
    expect(tick).not.toHaveBeenCalled();
  });

  it("caps the delay at 2^31-1 ms and does not report early for a far expiry", () => {
    vi.setSystemTime(0);
    const far = 30 * 24 * 3600 * 1000; // 30 days > 2^31-1 ms (24.8 days)
    expect(far).toBeGreaterThan(MAX_TIMEOUT);
    const tick = vi.fn();
    watchExpiry([far], tick);
    vi.advanceTimersByTime(MAX_TIMEOUT);
    expect(tick).not.toHaveBeenCalled(); // woke early, re-armed
    vi.advanceTimersByTime(far - MAX_TIMEOUT);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("an already expired status schedules nothing", () => {
    vi.setSystemTime(5000);
    const tick = vi.fn();
    watchExpiry([1000], tick);
    vi.advanceTimersByTime(1e6);
    expect(tick).not.toHaveBeenCalled();
  });
});

describe("presetExpiry", () => {
  const now = new Date(2026, 11, 22, 15, 30).getTime();
  it("adds the preset durations", () => {
    expect(presetExpiry("30m", now) - now).toBe(30 * 60_000);
    expect(presetExpiry("1h", now) - now).toBe(3_600_000);
    expect(presetExpiry("4h", now) - now).toBe(4 * 3_600_000);
  });
  it("today ends at the next local midnight", () => {
    expect(new Date(presetExpiry("today", now)).getHours()).toBe(0);
    expect(new Date(presetExpiry("today", now)).getDate()).toBe(23);
  });
  it("until I clear it stays inside the server limit of 30 days", () => {
    expect(presetExpiry("never", now) - now).toBeLessThan(30 * 24 * 3600 * 1000);
  });
});
