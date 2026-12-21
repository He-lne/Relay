import { describe, expect, it } from "vitest";
import { emptyBlob, getDef } from "../../../../../shared/settings";
import type { SettingsSnapshot } from "../../../../lib/settingsStore";
import { defaultScope, layerOf, modifiedSet, rankOf, scopeStates, visibleGroups } from "../logic";

const t = (k: string) =>
  ({ "settings.theme.label": "Theme", "settings.theme.help": "", "settings.sounds.label": "Sounds" })[k] ?? "";
const snap = (over: Partial<SettingsSnapshot> = {}): SettingsSnapshot => ({
  doc: emptyBlob(),
  device: {},
  app: {},
  version: 0,
  dirty: false,
  ...over,
});

describe("rankOf", () => {
  it("maps the account to a rank", () => {
    expect(rankOf({ superAdmin: true, role: "admin" })).toBe("owner");
    expect(rankOf({ superAdmin: false, role: "admin" })).toBe("admin");
    expect(rankOf({ superAdmin: false, role: "user" })).toBe("user");
  });
});

describe("scopeStates", () => {
  it("disables place scopes until a place is open, with a reason", () => {
    const st = scopeStates(getDef("presence")!, "user", {});
    expect(st.find((s) => s.scope === "userServer")).toEqual({
      scope: "userServer",
      enabled: false,
      reason: "needsPlace",
    });
    expect(
      scopeStates(getDef("presence")!, "user", { serverId: "abcdef12" }).find((s) => s.scope === "userServer")?.enabled,
    ).toBe(true);
  });
  it("lets only the owner write app scope", () => {
    const def = getDef("maintenance")!;
    expect(scopeStates(def, "admin", {})[0]).toEqual({ scope: "app", enabled: false, reason: "noPermission" });
    expect(scopeStates(def, "owner", {})[0].enabled).toBe(true);
  });
  it("starts on the account scope", () => {
    expect(defaultScope(scopeStates(getDef("theme")!, "user", {}))).toBe("user");
    expect(defaultScope(scopeStates(getDef("maintenance")!, "user", {}))).toBeNull();
  });
});

describe("modifiedSet and layerOf", () => {
  it("sees changes in every layer", () => {
    const s = snap({ device: { uiScale: 120 }, app: { maintenance: true } });
    s.doc.user = { theme: "dark" };
    s.doc.userServer = { abcdef12: { presence: "dnd" } };
    expect([...modifiedSet(s)].sort()).toEqual(["maintenance", "presence", "theme", "uiScale"]);
    expect(layerOf(s, "userServer", { serverId: "abcdef12" })).toEqual({ presence: "dnd" });
    expect(layerOf(s, "userChannel", {})).toEqual({});
  });
});

describe("visibleGroups", () => {
  it("filters by words and by modified", () => {
    const all = visibleGroups("", false, new Set(), t);
    expect(all.length).toBeGreaterThan(3);
    const found = visibleGroups("night", false, new Set(), t).flatMap((g) => g.defs.map((d) => d.key));
    expect(found).toContain("theme");
    const mod = visibleGroups("", true, new Set(["theme"]), t);
    expect(mod.map((g) => g.id)).toEqual(["appearance"]);
    expect(mod[0].defs.map((d) => d.key)).toEqual(["theme"]);
    expect(visibleGroups("zzzz", false, new Set(), t)).toEqual([]);
  });
});
