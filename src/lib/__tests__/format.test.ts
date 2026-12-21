import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDayDivider, formatListTime, formatRelative, formatTime, sameDay, setTimeFormat } from "../format";

const NOW = new Date(2026, 5, 15, 14, 30).getTime();
const DAY = 86_400_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  setTimeFormat("auto");
});

describe("format", () => {
  it("sameDay compares calendar days, not 24h windows", () => {
    expect(sameDay(new Date(2026, 5, 15, 0, 1).getTime(), new Date(2026, 5, 15, 23, 59).getTime())).toBe(true);
    expect(sameDay(new Date(2026, 5, 15, 23, 59).getTime(), new Date(2026, 5, 16, 0, 1).getTime())).toBe(false);
  });

  it("honours the 12h / 24h setting", () => {
    setTimeFormat("24h");
    expect(formatTime(NOW)).toContain("14");
    setTimeFormat("12h");
    expect(formatTime(NOW)).toMatch(/2.*30/);
    expect(formatTime(NOW)).not.toContain("14");
  });

  it("list time: time today, Yesterday, then weekday, then date", () => {
    expect(formatListTime(NOW)).toBe(formatTime(NOW));
    expect(formatListTime(NOW - DAY)).toBe("Yesterday");
    expect(formatListTime(NOW - 3 * DAY)).not.toBe("Yesterday");
    expect(formatListTime(NOW - 20 * DAY)).toMatch(/\d/);
  });

  it("relative time buckets", () => {
    expect(formatRelative(NOW - 10_000)).toBe("just now");
    expect(formatRelative(NOW - 5 * 60_000)).toMatch(/5/);
    expect(formatRelative(NOW - 3 * 3_600_000)).toMatch(/3/);
    expect(formatRelative(NOW - 3 * DAY)).toMatch(/3/);
    expect(formatRelative(NOW - 90 * DAY)).toMatch(/\d/);
  });

  it("day divider says Today / Yesterday", () => {
    expect(formatDayDivider(NOW)).toBe("Today");
    expect(formatDayDivider(NOW - DAY)).toBe("Yesterday");
  });
});
