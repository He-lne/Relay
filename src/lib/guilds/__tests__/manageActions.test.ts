import { describe, expect, it } from "vitest";
import { P } from "../../../../shared/permissions";
import type { MemberEntry, Structure } from "../../../../shared/types/guilds";
import {
  canActOnMember,
  canAssignRole,
  canJoin,
  groupMembers,
  inviteLink,
  isEmptyOverride,
  mustAcceptRules,
  parseInviteCode,
  togglePerm,
  triOf,
  viewChanged,
  viewerContext,
  withTri,
} from "../manageActions";

const roles: Structure["roles"] = [
  { id: "ev", name: "@everyone", color: null, position: 0, perms: P.view | P.send },
  { id: "mod", name: "Mod", color: null, position: 5, perms: P.kick | P.manageRoles },
  { id: "vip", name: "VIP", color: null, position: 2, perms: P.embed },
];
const struct = (roleIds: string[], isOwner = false): Pick<Structure, "me" | "roles"> => ({
  me: { perms: 0, roleIds, isOwner },
  roles,
});
const m = (userId: string, roleIds: string[]): MemberEntry => ({ userId, joinedAt: 0, roleIds });

describe("join gating", () => {
  it("needs acceptance only when rules exist", () => {
    expect(mustAcceptRules("")).toBe(false);
    expect(mustAcceptRules("   ")).toBe(false);
    expect(mustAcceptRules("Be kind")).toBe(true);
    expect(canJoin("", false)).toBe(true);
    expect(canJoin("Be kind", false)).toBe(false);
    expect(canJoin("Be kind", true)).toBe(true);
  });
});

describe("invite links", () => {
  it("builds and parses", () => {
    const link = inviteLink("https://x.test", "abc123");
    expect(link).toBe("https://x.test/?guild-join=abc123");
    expect(parseInviteCode(link)).toBe("abc123");
    expect(parseInviteCode(" abc123 ")).toBe("abc123");
    expect(parseInviteCode("not a code!")).toBe("");
  });
});

describe("groupMembers", () => {
  const users = {
    a: { id: "a", username: "a", displayName: "Zed", x25519: null, ed25519: null },
    b: { id: "b", username: "b", displayName: "amy", x25519: null, ed25519: null },
  };
  it("groups by top role, roleless last, sorted by name", () => {
    const g = groupMembers([m("a", ["vip", "mod"]), m("b", ["vip"]), m("c", [])], roles, users);
    expect(g.map((x) => x.role?.id ?? null)).toEqual(["mod", "vip", null]);
    expect(g[0].members.map((x) => x.userId)).toEqual(["a"]);
  });
});

describe("hierarchy", () => {
  it("lets a mod act below but not on equal or the owner", () => {
    const ctx = viewerContext(struct(["mod"]));
    const s = { roles };
    expect(canActOnMember(ctx, s, m("x", ["vip"]), "o")).toBe(true);
    expect(canActOnMember(ctx, s, m("y", ["mod"]), "o")).toBe(false);
    expect(canActOnMember(ctx, s, m("o", []), "o")).toBe(false);
    expect(canAssignRole(ctx, roles[2])).toBe(false); // would hand out EMBED which the mod lacks
    expect(canAssignRole(viewerContext(struct([], true)), roles[2])).toBe(true);
  });
});

describe("overrides", () => {
  it("cycles tri-state and detects VIEW change", () => {
    const denied = withTri(undefined, "view", "deny");
    expect(triOf(denied, "view")).toBe("deny");
    expect(viewChanged(undefined, denied)).toBe(true);
    const sendAllowed = withTri(denied, "send", "allow");
    expect(viewChanged(denied, sendAllowed)).toBe(false);
    const back = withTri(withTri(sendAllowed, "view", "inherit"), "send", "inherit");
    expect(isEmptyOverride(back)).toBe(true);
    expect(togglePerm(0, "send", true)).toBe(P.send);
    expect(togglePerm(P.send | P.view, "send", false)).toBe(P.view);
  });
});
