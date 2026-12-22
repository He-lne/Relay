import { describe, expect, it } from "vitest";
import { getDef } from "../registry";

describe("security settings", () => {
  it("registers the Phase 1 entries in the security section, per user and synced", () => {
    for (const key of [
      "sessionLifetimeDays",
      "idleSignOutMinutes",
      "loginAlerts",
      "keyChangeWarning",
      "requireReauthSensitive",
    ]) {
      const d = getDef(key);
      expect(d, key).toBeDefined();
      expect(d!.section).toBe("security");
      expect(d!.scopes).toEqual(["user"]);
      expect(d!.sync).toBe(true);
    }
  });
  it("has the agreed ranges and defaults", () => {
    expect(getDef("sessionLifetimeDays")).toMatchObject({ type: "number", min: 1, max: 90 });
    expect(getDef("idleSignOutMinutes")).toMatchObject({ type: "number", min: 0, max: 240, default: 0 });
    expect(getDef("keyChangeWarning")).toMatchObject({ type: "enum", options: ["block", "warn", "allow"] });
  });
});
