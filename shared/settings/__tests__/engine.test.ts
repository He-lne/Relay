import { describe, expect, it } from "vitest";
import {
  applyPreset,
  canWrite,
  checkValue,
  emptyBlob,
  exportValues,
  getDef,
  importValues,
  modifiedKeys,
  parseBlob,
  PRESETS,
  REGISTRY,
  requiredI18nKeys,
  resetAll,
  resetKey,
  resetSection,
  resolve,
  resolveAll,
  search,
  serializeBlob,
  setValue,
  type Layer,
} from "..";
import { DEFAULT_SETTINGS } from "../../types/settings";

describe("registry", () => {
  it("has unique keys, valid defaults and at least one scope each", () => {
    const seen = new Set<string>();
    for (const d of REGISTRY) {
      expect(seen.has(d.key)).toBe(false);
      seen.add(d.key);
      expect(d.scopes.length).toBeGreaterThan(0);
      expect(checkValue(d, d.default)).toEqual({ ok: true, value: d.default });
    }
  });

  it("covers every setting that exists today with the same default", () => {
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      expect(getDef(key), key).toBeDefined();
      expect(getDef(key)!.default, key).toEqual(value);
    }
  });

  it("device-only entries never sync", () => {
    for (const d of REGISTRY) if (d.scopes.length === 1 && d.scopes[0] === "device") expect(d.sync).toBe(false);
  });

  it("lists i18n keys for every label, help, option, section and preset", () => {
    const keys = requiredI18nKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("settings.theme.label");
    expect(keys).toContain("settings.theme.option.dark");
    expect(keys).toContain("settings.section.privacy");
    expect(keys).toContain("settings.preset.quiet");
  });
});

describe("validation", () => {
  it("rejects wrong types, unknown options, bad colors and long lists", () => {
    expect(checkValue(getDef("sounds")!, "yes").ok).toBe(false);
    expect(checkValue(getDef("theme")!, "neon").ok).toBe(false);
    expect(checkValue(getDef("accentColor")!, "#12345").ok).toBe(false);
    expect(checkValue(getDef("accentColor")!, "#123456").ok).toBe(true);
    expect(
      checkValue({ ...getDef("sounds")!, type: "list", maxItems: 1, itemMaxLength: 3, default: [] } as never, [
        "a",
        "b",
      ]).ok,
    ).toBe(false);
  });

  it("rejects or clamps numbers outside the range, and snaps to the step", () => {
    const size = getDef("messageSize")!;
    expect(checkValue(size, 99).ok).toBe(false);
    expect(checkValue(size, Number.NaN).ok).toBe(false);
    expect(checkValue(size, 99, true)).toEqual({ ok: true, value: 22 });
    expect(checkValue(getDef("uiScale")!, 101, true)).toEqual({ ok: true, value: 100 });
  });
});

describe("scope resolver", () => {
  const layers = (...l: Layer[]) => l;

  it("returns the default when nothing is set", () => {
    expect(resolve("wallpaper", [])).toEqual({ value: "plain", source: "default" });
  });

  it("the most specific allowed scope wins, whatever order layers arrive in", () => {
    const r = resolve(
      "wallpaper",
      layers(
        { scope: "userChannel", values: { wallpaper: "stars" } },
        { scope: "user", values: { wallpaper: "dots" } },
        { scope: "device", values: { wallpaper: "grid" } },
      ),
    );
    expect(r).toEqual({ value: "grid", source: "device" });
    const noDevice = resolve(
      "wallpaper",
      layers(
        { scope: "user", values: { wallpaper: "dots" } },
        { scope: "userChannel", values: { wallpaper: "stars" } },
      ),
    );
    expect(noDevice).toEqual({ value: "stars", source: "userChannel" });
  });

  it("ignores a value in a scope the setting does not allow, unknown keys and invalid values", () => {
    const all = resolveAll(
      layers(
        { scope: "userChannel", values: { theme: "dark", bogus: true, messageSize: 500 } },
        { scope: "user", values: { messageSize: 18 } },
      ),
    );
    expect(all.theme.source).toBe("default");
    expect(all.messageSize).toEqual({ value: 18, source: "user" });
    expect("bogus" in all).toBe(false);
  });

  it("an invalid stored value falls back to the default (clamped numbers stay in range)", () => {
    expect(resolve("messageSize", layers({ scope: "user", values: { messageSize: 500 } }))?.value).toBe(22);
    expect(resolve("theme", layers({ scope: "user", values: { theme: "neon" } }))).toEqual({
      value: "system",
      source: "default",
    });
  });

  it("a locked key from a higher layer cannot be overridden below", () => {
    const r = resolve(
      "registrationOpen",
      layers({ scope: "app", values: { registrationOpen: false }, locked: ["registrationOpen"] }),
    );
    expect(r).toEqual({ value: false, source: "app" });
    // presence allows user + userServer only; lock via a layer that allows it
    const lockedPresence = resolve(
      "presence",
      layers(
        { scope: "user", values: { presence: "dnd" }, locked: ["presence"] },
        { scope: "userServer", values: { presence: "online" } },
      ),
    );
    expect(lockedPresence).toEqual({ value: "dnd", source: "user" });
  });
});

describe("permissions", () => {
  it("anyone signed in may write their own scopes; the app scope is owner-only", () => {
    expect(canWrite("theme", "user", "user").ok).toBe(true);
    expect(canWrite("wallpaper", "userChannel", "user").ok).toBe(true);
    expect(canWrite("registrationOpen", "app", "admin")).toEqual({ ok: false, reason: "permission" });
    expect(canWrite("registrationOpen", "app", "owner").ok).toBe(true);
  });

  it("refuses unknown keys and scopes a setting does not allow", () => {
    expect(canWrite("nope", "user", "owner")).toEqual({ ok: false, reason: "unknown" });
    expect(canWrite("theme", "app", "owner")).toEqual({ ok: false, reason: "scope" });
    expect(canWrite("lastSeen", "userChannel", "owner")).toEqual({ ok: false, reason: "scope" });
  });

  it("setValue enforces permission, range, and drops keys set back to the default", () => {
    expect(setValue({}, "app", "maintenance", true, "admin")).toEqual({ ok: false, reason: "permission" });
    expect(setValue({}, "user", "messageSize", 99, "user").ok).toBe(false);
    const a = setValue({}, "user", "theme", "dark", "user");
    expect(a).toEqual({ ok: true, values: { theme: "dark" } });
    if (!a.ok) throw new Error("unreachable");
    expect(setValue(a.values, "user", "theme", "system", "user")).toEqual({
      ok: true,
      values: {},
    });
  });
});

describe("search, modified, reset", () => {
  const strings: Record<string, string> = {
    "settings.theme.label": "Theme",
    "settings.theme.help": "Light or dark look",
    "settings.sounds.label": "Sounds",
    "settings.sounds.help": "Play a sound for new messages",
    "settings.font.label": "Café police",
  };
  const t = (k: string) => strings[k] ?? "";

  it("finds by name, help text and synonym, case and accent insensitive", () => {
    expect(search("theme", t).map((d) => d.key)).toContain("theme");
    expect(search("DARK mode", t).map((d) => d.key)).toContain("theme");
    expect(search("ding", t).map((d) => d.key)).toEqual(["sounds"]);
    expect(search("cafe", t).map((d) => d.key)).toEqual(["font"]);
    expect(search("zzzz", t)).toEqual([]);
    expect(search("  ", t).length).toBe(REGISTRY.length);
  });

  it("lists only values that differ from the default", () => {
    expect(modifiedKeys({ theme: "dark", sounds: true, messageSize: 15, wallpaper: "stars" }).sort()).toEqual([
      "theme",
      "wallpaper",
    ]);
  });

  it("resets one option, one section, or everything", () => {
    const v = { theme: "dark", wallpaper: "stars", sounds: false };
    expect(resetKey(v, "theme")).toEqual({ wallpaper: "stars", sounds: false });
    expect(resetSection(v, "appearance")).toEqual({ sounds: false });
    expect(resetAll()).toEqual({});
    expect(v.theme).toBe("dark");
  });
});

describe("presets", () => {
  it("every preset value is valid for the user scope", () => {
    for (const p of PRESETS)
      for (const [k, v] of Object.entries(p.values))
        expect(setValue({}, "user", k, v, "user").ok, `${p.id}.${k}`).toBe(true);
  });
  it("applies on top of current values; default clears; unknown is null", () => {
    expect(applyPreset({ theme: "dark" }, "quiet")).toMatchObject({ theme: "dark", sounds: false });
    expect(applyPreset({ theme: "dark" }, "default")).toEqual({});
    expect(applyPreset({}, "nope")).toBeNull();
  });
});

describe("export and import", () => {
  const rank = "user" as const;
  it("round trips the modified values", () => {
    const values = { theme: "dark", messageSize: 18, accentColor: "#112233", sounds: true };
    const back = importValues(exportValues(values, "user"), "user", rank);
    expect(back).toEqual({
      ok: true,
      values: { theme: "dark", messageSize: 18, accentColor: "#112233" },
      dangerous: [],
    });
  });

  it("rejects the whole file on an unknown key, and names it", () => {
    const file = JSON.stringify({
      format: "relay-settings",
      version: 1,
      scope: "user",
      values: { theme: "dark", evil: 1 },
    });
    expect(importValues(file, "user", rank)).toEqual({ ok: false, errors: [{ key: "evil", reason: "unknown" }] });
  });

  it("rejects bad values, wrong scope keys, wrong file scope, bad JSON, wrong format, prototype keys", () => {
    const mk = (values: object, scope = "user") =>
      JSON.stringify({ format: "relay-settings", version: 1, scope, values });
    expect(importValues(mk({ messageSize: 99 }), "user", rank).ok).toBe(false);
    expect(importValues(mk({ uiScale: 100 }), "user", rank).ok).toBe(false); // device-only
    expect(importValues(mk({}, "device"), "user", rank).ok).toBe(false);
    expect(importValues("{nope", "user", rank).ok).toBe(false);
    expect(importValues("[]", "user", rank).ok).toBe(false);
    expect(importValues(JSON.stringify({ format: "x", version: 1, scope: "user", values: {} }), "user", rank).ok).toBe(
      false,
    );
    expect(
      importValues(
        '{"format":"relay-settings","version":1,"scope":"user","values":{"__proto__":{"a":1}}}',
        "user",
        rank,
      ).ok,
    ).toBe(false);
    expect(importValues("x".repeat(40_000), "user", rank).ok).toBe(false);
  });

  it("refuses app-scope imports without owner rank and flags dangerous keys", () => {
    const file = JSON.stringify({ format: "relay-settings", version: 1, scope: "app", values: { maintenance: true } });
    expect(importValues(file, "app", "admin")).toEqual({
      ok: false,
      errors: [{ key: "maintenance", reason: "permission" }],
    });
    expect(importValues(file, "app", "owner")).toEqual({
      ok: true,
      values: { maintenance: true },
      dangerous: ["maintenance"],
    });
  });
});

describe("user blob", () => {
  it("round trips, and drops unknown, device-only and invalid entries", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const text = JSON.stringify({
      v: 1,
      user: { theme: "dark", uiScale: 120, evil: 1, messageSize: 999 },
      userServer: { [id]: { presence: "dnd" }, "../x": { presence: "dnd" } },
      userChannel: { [id]: { wallpaper: "stars", theme: "dark" } },
    });
    const blob = parseBlob(text);
    expect(blob.user).toEqual({ theme: "dark", messageSize: 22 });
    expect(blob.userServer).toEqual({ [id]: { presence: "dnd" } });
    expect(blob.userChannel).toEqual({ [id]: { wallpaper: "stars" } });
    expect(parseBlob(serializeBlob(blob))).toEqual(blob);
  });
  it("never throws on garbage", () => {
    for (const bad of [null, "", "nope", "[]", '{"v":2}', '{"v":1,"user":5}'])
      expect(parseBlob(bad)).toEqual(emptyBlob());
  });
});
