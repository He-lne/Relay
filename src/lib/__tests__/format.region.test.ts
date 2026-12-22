import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refresh } from "../themeExtras";
import {
  chatTimeFormat,
  dayNumber,
  formatDateTime,
  formatDayDivider,
  formatListTime,
  formatTime,
  sameDay,
  setRegion,
  setTimeFormat,
} from "../format";

const auto = { timeZone: "auto", firstDay: "auto", numeric: null };
/** dateFormat is turned into a formatter by the lazy themeExtras chunk, so go through it like the app does. */
const dateFormat = (v: string) => refresh({ dateFormat: v });
// 2026-06-15 23:30 UTC = 2026-06-16 08:30 in Tokyo, 2026-06-15 19:30 in New York
const T = Date.UTC(2026, 5, 15, 23, 30);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T);
  setTimeFormat("24h");
});
afterEach(() => {
  vi.useRealTimers();
  setRegion(auto);
  setTimeFormat("auto");
});

describe("region settings", () => {
  it("timeZone changes the clock and the calendar day", () => {
    setRegion({ ...auto, timeZone: "Asia/Tokyo" });
    expect(formatTime(T)).toContain("08:30");
    expect(chatTimeFormat().format(T)).toContain("08");
    setRegion({ ...auto, timeZone: "America/New_York" });
    expect(formatTime(T)).toContain("19:30");
    expect(sameDay(T, Date.UTC(2026, 5, 15, 5, 0))).toBe(true); // 19:30 and 01:00 are both 15 June in New York
    setRegion({ ...auto, timeZone: "Asia/Tokyo" });
    expect(dayNumber(T)).toBe(dayNumber(Date.UTC(2026, 5, 16, 0, 0))); // both 16 June in Tokyo
    expect(formatDayDivider(T)).toBeTruthy();
  });

  it("seconds are only shown when asked for (timestampSeconds flag)", () => {
    expect(chatTimeFormat(false).format(T)).not.toMatch(/:\d\d:\d\d/);
    expect(chatTimeFormat(true).format(T)).toMatch(/:\d\d:\d\d/);
  });

  it("dateFormat orders numeric dates", async () => {
    const old = Date.UTC(2026, 0, 5, 12, 0);
    await dateFormat("dmy");
    expect(formatDateTime(old)).toMatch(/^05\/01, /);
    expect(formatDayDivider(old)).toBe("05/01/2026");
    await dateFormat("mdy");
    expect(formatDayDivider(old)).toBe("01/05/2026");
    await dateFormat("ymd");
    expect(formatDayDivider(old)).toBe("2026-01-05");
    await dateFormat("auto");
    expect(formatDayDivider(old)).not.toBe("2026-01-05");
  });

  it("firstDayOfWeek limits weekday names to the current week", () => {
    // Tuesday 2026-06-16 12:00 UTC; three days earlier is Saturday 13th (previous week for a Monday start)
    vi.setSystemTime(Date.UTC(2026, 5, 16, 12, 0));
    const sat = Date.UTC(2026, 5, 13, 12, 0);
    const auto2 = formatListTime(sat);
    expect(auto2).toMatch(/Sat/); // old behaviour: any day within 7 days is a weekday name
    setRegion({ ...auto, firstDay: "monday" });
    expect(formatListTime(sat)).not.toMatch(/Sat/); // before this Monday: shown as a date
    expect(formatListTime(Date.UTC(2026, 5, 15, 12, 0))).toBeTruthy();
    setRegion({ ...auto, firstDay: "saturday" });
    expect(formatListTime(sat)).toMatch(/Sat/); // the week starts on Saturday: it is in the current week
  });
});
