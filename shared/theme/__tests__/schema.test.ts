import { describe, expect, it } from "vitest";
import { parseBlob, checkValue, getDef, MAX_BLOB_BYTES, checkBlobLimits } from "../../settings";
import {
  colorBlindVariables,
  exportThemes,
  isAllowedVar,
  MAX_IMPORT_BYTES,
  MAX_NAME,
  MAX_THEME_JSON,
  OUTPUT_VARS,
  parseTheme,
  parseThemeImport,
  parseThemeJson,
  serializeTheme,
  themeVariables,
  THEME_TOKENS,
  type ThemeDef,
} from "../schema";

const colors = {
  accent: "#4f46e5",
  accent2: "#0ea5e9",
  bg: "#f4f4f5",
  surface: "#ffffff",
  text: "#18181b",
  muted: "#52525b",
  link: "#1d4ed8",
  danger: "#b91c1c",
  mention: "#fcd34d",
};
const good = { name: "Mine", base: "light", radius: 12, colors };
const clone = () => JSON.parse(JSON.stringify(good)) as typeof good & Record<string, unknown>;

describe("parseTheme", () => {
  it("accepts a valid theme and normalises hex", () => {
    const t = parseTheme({ ...good, colors: { ...colors, accent: "#ABC" } })!;
    expect(t.colors.accent).toBe("#aabbcc");
    expect(Object.getPrototypeOf(t.colors)).toBe(Object.prototype);
  });

  it("rejects everything that is not exactly a theme", () => {
    for (const bad of [
      null,
      undefined,
      1,
      "x",
      [],
      {},
      { ...good, name: "" },
      { ...good, base: "blue" },
      { ...good, radius: 25 },
      { ...good, radius: -1 },
      { ...good, radius: 1.5 },
      { ...good, radius: "12" },
      { ...good, radius: NaN },
      { ...good, colors: null },
      { ...good, colors: [] },
    ])
      expect(parseTheme(bad), JSON.stringify(bad)).toBeNull();
  });

  it("rejects every non-hex or CSS-injecting colour value", () => {
    const hostile = [
      "url(https://evil.example/x)",
      "url(javascript:alert(1))",
      "expression(alert(1))",
      "red",
      "rgb(0,0,0)",
      "#fff; background:url(x)",
      "#ffffff;",
      " #ffffff",
      "#ffffff\n",
      "#ffff",
      "#fffffff",
      "#ggg",
      "var(--accent)",
      "@import 'x'",
      "\\75rl(x)",
      "",
      "x".repeat(100_000),
      1,
      null,
      {},
      [],
    ];
    for (const v of hostile)
      for (const token of THEME_TOKENS)
        expect(
          parseTheme({ ...good, colors: { ...colors, [token]: v } }),
          `${token}=${String(v).slice(0, 30)}`,
        ).toBeNull();
  });

  it("needs every token (no partial themes)", () => {
    for (const token of THEME_TOKENS) {
      const c: Record<string, string> = { ...colors };
      delete c[token];
      expect(parseTheme({ ...good, colors: c })).toBeNull();
    }
  });

  it("never copies unknown keys, __proto__ or constructor", () => {
    const raw = JSON.parse(
      `{"name":"x","base":"dark","radius":4,"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"prototype":1,"colors":{"__proto__":{"polluted":true},"accent":"#111111","accent2":"#222222","bg":"#333333","surface":"#444444","text":"#ffffff","muted":"#eeeeee","link":"#dddddd","danger":"#cccccc","mention":"#bbbbbb","extra":"#000000"}}`,
    );
    const t = parseTheme(raw)!;
    expect(t).not.toBeNull();
    expect(Object.keys(t).sort()).toEqual(["base", "colors", "name", "radius"]);
    expect(Object.keys(t.colors).sort()).toEqual([...THEME_TOKENS].sort());
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((t as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("does not read inherited properties as theme data", () => {
    const proto = { name: "Inherited", base: "light", radius: 1, colors };
    expect(parseTheme(Object.create(proto))).toBeNull();
  });

  it("cleans the name: control and bidi characters, length", () => {
    const t = parseTheme({ ...good, name: "  A\u202Eb\u0000c\u200Bd  e  " })!;
    expect(t.name).toBe("Abcd e");
    expect(parseTheme({ ...good, name: "x".repeat(MAX_NAME) })).not.toBeNull();
    expect(parseTheme({ ...good, name: "x".repeat(MAX_NAME + 1) })).toBeNull();
    expect(parseTheme({ ...good, name: "\u202E\u200B" })).toBeNull();
    expect(parseTheme({ ...good, name: "<img src=x onerror=alert(1)>" })!.name).toBe("<img src=x onerror=alert(1)>"); // kept as text; rendered as a text node
  });

  it("survives deeply nested and huge input without throwing", () => {
    let deep: unknown = "#ffffff";
    for (let i = 0; i < 5000; i++) deep = { a: deep };
    expect(parseTheme({ ...good, colors: { ...colors, accent: deep } })).toBeNull();
    expect(parseTheme({ ...good, name: "n".repeat(10_000_000) })).toBeNull();
  });
});

describe("stored form", () => {
  it("round-trips and is small", () => {
    const text = serializeTheme(parseTheme(good) as ThemeDef);
    expect(text.length).toBeLessThan(MAX_THEME_JSON);
    expect(parseThemeJson(text)).toEqual(parseTheme(good));
  });
  it("rejects over-long, invalid and non-string stored text", () => {
    expect(parseThemeJson("x".repeat(MAX_THEME_JSON + 1))).toBeNull();
    expect(parseThemeJson("{")).toBeNull();
    expect(parseThemeJson("")).toBeNull();
    expect(parseThemeJson(5)).toBeNull();
    expect(parseThemeJson('{"__proto__":{}}')).toBeNull();
  });
});

describe("import", () => {
  it("accepts one theme or a pack and caps the count at 10", () => {
    expect(parseThemeImport(JSON.stringify(good))).toMatchObject({ ok: true });
    const pack = (n: number) => JSON.stringify({ format: "relay-theme", version: 1, themes: Array(n).fill(good) });
    expect(parseThemeImport(pack(10))).toMatchObject({ ok: true });
    expect(parseThemeImport(pack(11))).toEqual({ ok: false, error: "too_many" });
    expect(parseThemeImport(pack(0))).toEqual({ ok: false, error: "bad_shape" });
  });
  it("round-trips through export", () => {
    const t = parseTheme(good)!;
    const r = parseThemeImport(exportThemes([t, t]));
    expect(r).toMatchObject({ ok: true });
  });
  it("enforces the 8 KB cap in bytes before parsing", () => {
    expect(parseThemeImport("x".repeat(MAX_IMPORT_BYTES + 1))).toEqual({ ok: false, error: "too_large" });
    // 3-byte characters: fewer than 8192 chars but more than 8192 bytes
    expect(parseThemeImport('"' + "€".repeat(3000) + '"')).toEqual({ ok: false, error: "too_large" });
  });
  it("is all or nothing", () => {
    const r = parseThemeImport(
      JSON.stringify({ format: "relay-theme", version: 1, themes: [good, { ...good, base: "x" }] }),
    );
    expect(r).toEqual({ ok: false, error: "bad_theme" });
  });
  it("rejects wrong wrappers and non-JSON", () => {
    expect(parseThemeImport("nope")).toEqual({ ok: false, error: "not_json" });
    expect(parseThemeImport("[]")).toEqual({ ok: false, error: "bad_shape" });
    expect(parseThemeImport('{"themes":[]}')).toEqual({ ok: false, error: "bad_shape" });
    expect(parseThemeImport('{"format":"relay-theme","version":2,"themes":[]}')).toEqual({
      ok: false,
      error: "bad_shape",
    });
    expect(parseThemeImport(undefined)).toEqual({ ok: false, error: "bad_shape" });
  });
  it("rejects hostile themes in a pack", () => {
    const evil = { ...clone(), colors: { ...colors, link: "url(https://evil.example)" } };
    expect(parseThemeImport(JSON.stringify(evil))).toEqual({ ok: false, error: "bad_theme" });
  });
});

describe("output variables", () => {
  it("only produces whitelisted names with #rrggbb or Npx values", () => {
    for (const base of ["light", "dark"] as const) {
      const vars = themeVariables(parseTheme({ ...good, base })!);
      expect(Object.keys(vars).length).toBeGreaterThan(20);
      for (const [k, v] of Object.entries(vars)) {
        expect(OUTPUT_VARS.has(k), k).toBe(true);
        expect(isAllowedVar(k, v), `${k}=${v}`).toBe(true);
      }
    }
  });
  it("isAllowedVar rejects unknown names and CSS-looking values", () => {
    expect(isAllowedVar("--evil", "#ffffff")).toBe(false);
    expect(isAllowedVar("background", "#ffffff")).toBe(false);
    expect(isAllowedVar("--accent", "url(x)")).toBe(false);
    expect(isAllowedVar("--accent", "#fff")).toBe(false);
    expect(isAllowedVar("--accent", "#ffffff; x:y")).toBe(false);
    expect(isAllowedVar("--radius-xl", "12px")).toBe(true);
    expect(isAllowedVar("--radius-xl", "12px; x:y")).toBe(false);
    expect(isAllowedVar("--__proto__", "#ffffff")).toBe(false);
  });
  it("colour-blind palettes only touch semantic colours and stay whitelisted", () => {
    expect(colorBlindVariables("off", false)).toEqual({});
    expect(colorBlindVariables("__proto__", false)).toEqual({});
    for (const mode of ["deuteranopia", "protanopia", "tritanopia"])
      for (const dark of [false, true]) {
        const vars = colorBlindVariables(mode, dark);
        expect(Object.keys(vars)).toContain("--color-red-500");
        expect(Object.keys(vars)).toContain("--color-emerald-500");
        expect(Object.keys(vars)).toContain("--mention");
        for (const [k, v] of Object.entries(vars)) expect(isAllowedVar(k, v), k).toBe(true);
      }
    // the success and danger colours differ in every palette
    for (const mode of ["deuteranopia", "protanopia", "tritanopia"]) {
      const v = colorBlindVariables(mode, false);
      expect(v["--color-emerald-500"]).not.toBe(v["--color-red-500"]);
    }
  });
});

describe("registry re-validates themes (synced blob cannot smuggle a bad one)", () => {
  const text = serializeTheme(parseTheme(good)!);
  it("checkValue accepts valid themes and refuses invalid ones", () => {
    const def = getDef("customTheme")!;
    expect(checkValue(def, text).ok).toBe(true);
    expect(checkValue(def, "").ok).toBe(true);
    expect(checkValue(def, '{"name":"x"}').ok).toBe(false);
    expect(checkValue(def, text.replace("#4f46e5", "url(x)")).ok).toBe(false);
    const presets = getDef("themePresets")!;
    expect(checkValue(presets, [text]).ok).toBe(true);
    expect(checkValue(presets, [""]).ok).toBe(false);
    expect(checkValue(presets, Array(11).fill(text)).ok).toBe(false);
    expect(checkValue(presets, [text, "{}"]).ok).toBe(false);
  });
  it("parseBlob drops a hostile customTheme and bad presets but keeps good data", () => {
    const hostile = {
      v: 1,
      user: {
        customTheme: text.replace("#18181b", "url(https://evil.example)"),
        themePresets: [text, '{"name":"x"}'],
        highContrast: true,
      },
      userServer: {},
      userChannel: {},
    };
    const doc = parseBlob(JSON.stringify(hostile));
    expect(doc.user.customTheme).toBeUndefined();
    expect(doc.user.themePresets).toBeUndefined();
    expect(doc.user.highContrast).toBe(true);
    const ok = parseBlob(
      JSON.stringify({ v: 1, user: { customTheme: text, themePresets: [text] }, userServer: {}, userChannel: {} }),
    );
    expect(ok.user.customTheme).toBe(text);
    expect(ok.user.themePresets).toEqual([text]);
  });
  it("ten presets plus the active theme fit in the blob limit", () => {
    const t = serializeTheme(parseTheme({ ...good, name: "n".repeat(MAX_NAME) })!);
    const blob = JSON.stringify({
      v: 1,
      user: { customTheme: t, themePresets: Array(10).fill(t) },
      userServer: {},
      userChannel: {},
    });
    expect(blob.length).toBeLessThan(MAX_BLOB_BYTES / 2);
    expect(checkBlobLimits(blob).ok).toBe(true);
  });
});
