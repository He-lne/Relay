import { describe, expect, it } from "vitest";
import { displayName } from "../manageActions";
import { shownName } from "../names";

describe("nickname display fallback", () => {
  const u = { username: "ana", displayName: "Ana K", nickname: "Annie" };
  it("nickname first, then display name, then username, then the fallback", () => {
    expect(shownName(u, "?")).toBe("Annie");
    expect(shownName({ ...u, nickname: null }, "?")).toBe("Ana K");
    expect(shownName({ ...u, nickname: "  " }, "?")).toBe("Ana K");
    expect(shownName({ username: "ana", displayName: "", nickname: undefined }, "?")).toBe("ana");
    expect(shownName(undefined, "unknown")).toBe("unknown");
  });
  it("member lists use the same rule", () => {
    expect(displayName({ ...u, id: "1", x25519: null, ed25519: null }, "?")).toBe("Annie");
    expect(displayName({ ...u, nickname: null, id: "1", x25519: null, ed25519: null }, "?")).toBe("Ana K");
  });
});
