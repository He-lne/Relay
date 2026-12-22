import { describe, expect, it } from "vitest";
import { ApiError } from "../../api";
import { REPORT_CHOICES, TIMEOUT_CHOICES, formatRemaining, isTimedOut, reportErrorKey, snippet } from "../modActions";

describe("modActions", () => {
  it("offers only timeouts the server accepts, and never the automod report reason", () => {
    for (const m of TIMEOUT_CHOICES) expect(m >= 1 && m <= 40320).toBe(true);
    expect(REPORT_CHOICES).not.toContain("automod");
    expect(REPORT_CHOICES).toContain("spam");
  });
  it("isTimedOut is false for null, past and equal times", () => {
    expect(isTimedOut(null, 10)).toBe(false);
    expect(isTimedOut(undefined, 10)).toBe(false);
    expect(isTimedOut(10, 10)).toBe(false);
    expect(isTimedOut(11, 10)).toBe(true);
  });
  it("formats a countdown", () => {
    expect(formatRemaining(0)).toBe("0:00");
    expect(formatRemaining(9_001)).toBe("0:10");
    expect(formatRemaining(90_000)).toBe("1:30");
    expect(formatRemaining(3_600_000 + 5 * 60_000)).toBe("1h 05m");
    expect(formatRemaining(2 * 86_400_000 + 3 * 3_600_000)).toBe("2d 3h");
    expect(formatRemaining(-5)).toBe("0:00");
  });
  it("maps report failures to messages", () => {
    expect(reportErrorKey(new ApiError(409, "x"))).toBe("guild.mod.report.duplicate");
    expect(reportErrorKey(new ApiError(400, "x"))).toBe("guild.mod.report.own");
    expect(reportErrorKey(new ApiError(429, "x"))).toBe("guild.mod.report.limit");
    expect(reportErrorKey(new ApiError(500, "x"))).toBeNull();
    expect(reportErrorKey(new Error("x"))).toBeNull();
  });
  it("snippets collapse whitespace and cut by code point", () => {
    expect(snippet(null)).toBe("");
    expect(snippet("a \n b")).toBe("a b");
    expect(snippet("😀".repeat(10), 4)).toBe("😀😀😀😀...");
  });
});
