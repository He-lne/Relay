import { describe, expect, it } from "vitest";
import { passwordProblem, passwordStrength } from "../password";

describe("password rules", () => {
  it("rejects common passwords and username reuse", () => {
    expect(passwordProblem("password123")).toMatch(/too common/);
    expect(passwordProblem("relayfan-2026!", "relayfan")).toMatch(/username/);
  });

  it("accepts a strong password and scores it above a weak one", () => {
    expect(passwordProblem("correct-Horse-9-battery")).toBeNull();
    expect(passwordStrength("correct-Horse-9-battery")).toBeGreaterThan(passwordStrength("password123"));
  });
});

describe("password rules, edge cases", () => {
  it("enforces length bounds", () => {
    expect(passwordProblem("short1!")).toMatch(/at least/);
    expect(passwordProblem("a1!".repeat(100))).toMatch(/at most/);
  });
  it("rejects repeated characters and low variety", () => {
    expect(passwordProblem("aaaaaaaaaaaa")).toMatch(/too common/);
    expect(passwordProblem("abababababab")).toMatch(/mix of different/);
  });
  it("scores 0 for refused passwords and stays within 1-4 otherwise", () => {
    expect(passwordStrength("password123")).toBe(0);
    const s = passwordStrength("correct-Horse-9-battery-staple");
    expect(s).toBeGreaterThanOrEqual(1);
    expect(s).toBeLessThanOrEqual(4);
  });
});
