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
