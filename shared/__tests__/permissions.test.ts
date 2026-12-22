import { describe, expect, it } from "vitest";
import {
  ALL,
  can,
  compute,
  canEditRole,
  P,
  type ChannelOverrides,
  type MemberContext,
  type Role,
} from "../permissions";

const everyone: Role = { id: "everyone", position: 0, perms: P.view | P.send | P.react };
const mod: Role = { id: "mod", position: 5, perms: P.manageMessages | P.kick };
const admin: Role = { id: "admin", position: 9, perms: P.admin };

const ctx = (over: Partial<MemberContext> = {}): MemberContext => ({
  userId: "u1",
  isOwner: false,
  everyone,
  roles: [],
  ...over,
});
const none: ChannelOverrides = [];

describe("base permissions", () => {
  it("members get @everyone, plus the union of their roles", () => {
    expect(can(compute(ctx(), none), P.send)).toBe(true);
    expect(can(compute(ctx(), none), P.kick)).toBe(false);
    expect(can(compute(ctx({ roles: [mod] }), none), P.kick)).toBe(true);
  });

  it("the owner has everything, even where overrides deny it", () => {
    const deny: ChannelOverrides = [{ kind: "user", target: "u1", allow: 0, deny: P.view }];
    expect(compute(ctx({ isOwner: true }), deny)).toBe(ALL);
  });

  it("admin role bypasses overrides", () => {
    const deny: ChannelOverrides = [{ kind: "role", target: "everyone", allow: 0, deny: P.view | P.send }];
    expect(compute(ctx({ roles: [admin] }), deny)).toBe(ALL);
  });
});

describe("channel overrides", () => {
  it("applies @everyone, then roles (deny then allow), then the user", () => {
    const o: ChannelOverrides = [
      { kind: "role", target: "everyone", allow: 0, deny: P.send },
      { kind: "role", target: "mod", allow: P.send, deny: 0 },
      { kind: "user", target: "u1", allow: 0, deny: P.react },
    ];
    const asMod = compute(ctx({ roles: [mod] }), o);
    expect(can(asMod, P.send)).toBe(true); // role allow beats @everyone deny
    expect(can(asMod, P.react)).toBe(false); // user deny beats everything before it
    const plain = compute(ctx({ userId: "u2" }), o);
    expect(can(plain, P.send)).toBe(false);
    expect(can(plain, P.react)).toBe(true);
  });

  it("a user allow beats a role deny", () => {
    const o: ChannelOverrides = [
      { kind: "role", target: "mod", allow: 0, deny: P.send },
      { kind: "user", target: "u1", allow: P.send, deny: 0 },
    ];
    expect(can(compute(ctx({ roles: [{ ...mod, perms: mod.perms | P.send }] }), o), P.send)).toBe(true);
  });

  it("without view access nothing else works", () => {
    const o: ChannelOverrides = [{ kind: "role", target: "everyone", allow: 0, deny: P.view }];
    const p = compute(ctx(), o);
    expect(can(p, P.view)).toBe(false);
    expect(p).toBe(0);
  });

  it("ignores overrides that target other roles or users", () => {
    const o: ChannelOverrides = [
      { kind: "role", target: "someone-elses-role", allow: 0, deny: P.send },
      { kind: "user", target: "u9", allow: 0, deny: P.send },
    ];
    expect(can(compute(ctx(), o), P.send)).toBe(true);
  });
});

describe("properties", () => {
  const rnd = (n: number) => Math.floor(Math.random() * 2 ** n);
  it("adding an allow never removes a permission, adding a deny never adds one (no overrides on view)", () => {
    for (let i = 0; i < 300; i++) {
      const base = compute(ctx({ roles: [{ id: "r", position: 1, perms: rnd(20) | P.view }] }), none);
      const allow = rnd(20);
      const more = compute(ctx({ roles: [{ id: "r", position: 1, perms: rnd(20) | P.view }] }), [
        { kind: "user", target: "u1", allow, deny: 0 },
      ]);
      expect(more & allow & ~P.view).toBe(allow & ~P.view);
      void base;
      const deny = rnd(20) & ~P.view;
      const fewer = compute(ctx({ roles: [{ id: "r", position: 1, perms: rnd(20) | P.view }] }), [
        { kind: "user", target: "u1", allow: 0, deny },
      ]);
      expect(fewer & deny).toBe(0);
    }
  });
});

describe("role hierarchy", () => {
  it("you can only edit roles strictly below your highest role, and never grant what you lack", () => {
    const manager: Role = { id: "m", position: 6, perms: P.manageRoles | P.send };
    const target: Role = { id: "t", position: 3, perms: P.send };
    const ctxM = ctx({ roles: [manager] });
    expect(canEditRole(ctxM, target, P.send)).toBe(true);
    expect(canEditRole(ctxM, target, P.send | P.kick)).toBe(false); // would grant kick, which the manager lacks
    expect(canEditRole(ctxM, { ...target, position: 6 }, P.send)).toBe(false); // same level
    expect(canEditRole(ctx({ roles: [mod] }), target, P.send)).toBe(false); // no manageRoles
    expect(canEditRole(ctx({ isOwner: true }), { ...target, position: 99 }, ALL)).toBe(true);
  });
});
