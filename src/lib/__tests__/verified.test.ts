import { beforeEach, describe, expect, it } from "vitest";
import { clearVerified, markVerified, verifyState } from "../verified";

beforeEach(() => localStorage.clear());

describe("verified contacts", () => {
  it("starts unverified, verifies, and flags a changed number", () => {
    expect(verifyState("Bob", "11111")).toBe("unverified");
    markVerified("Bob", "11111");
    expect(verifyState("bob", "11111")).toBe("verified");
    expect(verifyState("bob", "22222")).toBe("changed");
    clearVerified("bob");
    expect(verifyState("bob", "11111")).toBe("unverified");
  });
  it("survives corrupt storage", () => {
    localStorage.setItem("relay.verifiedKeys", "[1,2");
    expect(verifyState("bob", "1")).toBe("unverified");
    localStorage.setItem("relay.verifiedKeys", "[]");
    expect(verifyState("bob", "1")).toBe("unverified");
  });
});
