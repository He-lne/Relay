import { colorInfo } from "../types/colors";
import { MENTION_ALPHA, mixHex, normalizeHex, readableOn, type ThemeColors } from "./contrast";

/**
 * Custom theme: a closed, colour-only document (R8). Nothing the user writes ever reaches CSS as text:
 * parsing rebuilds a fresh object from the schema keys, and the only CSS written is `style.setProperty(name, value)`
 * for names in OUTPUT_VARS with values this module generated (#rrggbb or Npx).
 */

export const THEME_TOKENS = [
  "accent",
  "accent2",
  "bg",
  "surface",
  "text",
  "muted",
  "link",
  "danger",
  "mention",
] as const satisfies readonly (keyof ThemeColors)[];
export type ThemeToken = (typeof THEME_TOKENS)[number];

export const MAX_PRESETS = 10;
export const MAX_NAME = 40;
/** Stored theme JSON (registry string), and the cap for one pasted or loaded import file. */
export const MAX_THEME_JSON = 700;
export const MAX_IMPORT_BYTES = 8 * 1024;
export const MAX_RADIUS = 24;

export interface ThemeDef {
  name: string;
  base: "light" | "dark";
  radius: number;
  colors: ThemeColors;
}

/** Control characters, bidi overrides/isolates, zero-width and line separators: never kept in a name. */
// eslint-disable-next-line no-control-regex
const BAD_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

export function cleanName(v: unknown): string | null {
  if (typeof v !== "string" || v.length > MAX_NAME * 4) return null;
  const s = v.replace(BAD_NAME_CHARS, "").replace(/\s+/g, " ").trim().normalize("NFC");
  return s.length >= 1 && s.length <= MAX_NAME ? s : null;
}

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Strict parse of one theme object. Unknown keys (including __proto__, constructor) are ignored, never copied. */
export function parseTheme(raw: unknown): ThemeDef | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const name = cleanName(own(r, "name") ? r.name : undefined);
  if (!name) return null;
  const base = own(r, "base") ? r.base : undefined;
  if (base !== "light" && base !== "dark") return null;
  const radius = own(r, "radius") ? r.radius : undefined;
  if (typeof radius !== "number" || !Number.isInteger(radius) || radius < 0 || radius > MAX_RADIUS) return null;
  const rawColors = own(r, "colors") ? r.colors : undefined;
  if (!rawColors || typeof rawColors !== "object" || Array.isArray(rawColors)) return null;
  const colors = {} as Record<ThemeToken, string>;
  for (const token of THEME_TOKENS) {
    const hex = own(rawColors, token) ? normalizeHex((rawColors as Record<string, unknown>)[token]) : null;
    if (!hex) return null;
    colors[token] = hex;
  }
  return { name, base, radius, colors };
}

export const serializeTheme = (t: ThemeDef): string =>
  JSON.stringify({ name: t.name, base: t.base, radius: t.radius, colors: t.colors });

/** Stored form (registry string): "" means no custom theme. */
export function parseThemeJson(text: unknown): ThemeDef | null {
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_THEME_JSON) return null;
  try {
    return parseTheme(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Registry hook: "" or a valid theme (re-checked on every blob load, so a synced hostile value is dropped). */
export const isValidThemeJson = (text: string): boolean => text === "" || parseThemeJson(text) !== null;

export type ImportError = "too_large" | "not_json" | "bad_shape" | "bad_theme" | "too_many";

/** Parses an import/export file: one theme, or { format: "relay-theme", version: 1, themes: [...] }. All or nothing. */
export function parseThemeImport(text: unknown): { ok: true; themes: ThemeDef[] } | { ok: false; error: ImportError } {
  if (typeof text !== "string") return { ok: false, error: "bad_shape" };
  if (text.length > MAX_IMPORT_BYTES || new TextEncoder().encode(text).length > MAX_IMPORT_BYTES)
    return { ok: false, error: "too_large" };
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, error: "not_json" };
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { ok: false, error: "bad_shape" };
  const d = doc as Record<string, unknown>;
  const list = own(d, "themes") ? d.themes : [doc];
  if (own(d, "themes") && (d.format !== "relay-theme" || d.version !== 1)) return { ok: false, error: "bad_shape" };
  if (!Array.isArray(list)) return { ok: false, error: "bad_shape" };
  if (list.length === 0) return { ok: false, error: "bad_shape" };
  if (list.length > MAX_PRESETS) return { ok: false, error: "too_many" };
  const themes: ThemeDef[] = [];
  for (const item of list) {
    const t = parseTheme(item);
    if (!t) return { ok: false, error: "bad_theme" };
    themes.push(t);
  }
  return { ok: true, themes };
}

export const exportThemes = (themes: readonly ThemeDef[]): string =>
  JSON.stringify({ format: "relay-theme", version: 1, themes }, null, 2);

// ---------------------------------------------------------------------------
// Output: the only CSS variables a theme (or the colour-blind palette) may set
// ---------------------------------------------------------------------------

const SHADES = ["50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950"] as const;
const FAMILY_SHADES = ["400", "500", "600", "700"] as const;

export const OUTPUT_VARS: ReadonlySet<string> = new Set([
  "--accent",
  "--accent-ink",
  "--accent-fg",
  "--accent-2",
  "--link",
  "--mention",
  "--color-white",
  ...SHADES.map((s) => `--color-zinc-${s}`),
  ...["red", "emerald", "amber"].flatMap((f) => FAMILY_SHADES.map((s) => `--color-${f}-${s}`)),
  "--radius-lg",
  "--radius-xl",
  "--radius-2xl",
]);

const VALUE_RE = /^(?:#[0-9a-f]{6}|\d{1,2}px)$/;

/** True only for a whitelisted name and a value this module could have produced. */
export const isAllowedVar = (name: string, value: string): boolean => OUTPUT_VARS.has(name) && VALUE_RE.test(value);

/** 400..700 of one semantic colour family (red = danger, emerald = success, amber = warn). */
export function familyVars(family: "red" | "emerald" | "amber", color: string, dark: boolean): Record<string, string> {
  const c = normalizeHex(color) ?? "#888888";
  const shades = dark
    ? [c, c, mixHex(c, "#000000", 0.15), mixHex(c, "#000000", 0.3)]
    : [mixHex(c, "#ffffff", 0.3), c, c, mixHex(c, "#000000", 0.2)];
  return Object.fromEntries(FAMILY_SHADES.map((s, i) => [`--color-${family}-${s}`, shades[i]]));
}

/** Everything a validated theme sets. Keys are all in OUTPUT_VARS; values are #rrggbb or Npx. */
export function themeVariables(t: ThemeDef): Record<string, string> {
  const { colors: c, base, radius } = t;
  const dark = base === "dark";
  const accent = colorInfo(c.accent as never);
  const scale: string[] = dark
    ? [
        c.text, //50
        c.text, //100
        mixHex(c.muted, c.text, 0.9), //200
        mixHex(c.muted, c.text, 0.65), //300
        mixHex(c.muted, c.text, 0.35), //400
        c.muted, //500
        mixHex(c.surface, c.text, 0.32), //600
        mixHex(c.surface, c.text, 0.2), //700
        mixHex(c.surface, c.text, 0.1), //800
        c.surface, //900
        c.bg, //950
      ]
    : [
        c.bg, //50
        mixHex(c.bg, c.text, 0.06), //100
        mixHex(c.bg, c.text, 0.13), //200
        mixHex(c.bg, c.text, 0.24), //300
        mixHex(c.bg, c.muted, 0.55), //400
        c.muted, //500
        mixHex(c.muted, c.text, 0.4), //600
        mixHex(c.muted, c.text, 0.7), //700
        mixHex(c.muted, c.text, 0.9), //800
        c.text, //900
        c.text, //950
      ];
  const out: Record<string, string> = {
    "--accent": c.accent,
    "--accent-ink": accent.ink,
    "--accent-fg": readableOn(c.accent, c.bg, c.text),
    "--accent-2": c.accent2,
    "--link": c.link,
    "--mention": c.mention,
    "--color-white": dark ? c.text : c.surface,
    ...familyVars("red", c.danger, dark),
    "--radius-lg": `${Math.round((radius * 8) / 12)}px`,
    "--radius-xl": `${radius}px`,
    "--radius-2xl": `${Math.round((radius * 16) / 12)}px`,
  };
  SHADES.forEach((s, i) => (out[`--color-zinc-${s}`] = scale[i]));
  return out;
}

// ---------------------------------------------------------------------------
// Colour-blind palettes (semantic colours only; Okabe-Ito based)
// ---------------------------------------------------------------------------

export const COLOR_BLIND_MODES = ["off", "deuteranopia", "protanopia", "tritanopia"] as const;
export type ColorBlindMode = (typeof COLOR_BLIND_MODES)[number];

interface Semantic {
  success: string;
  danger: string;
  warn: string;
  mention: string;
}
const CB: Record<Exclude<ColorBlindMode, "off">, { light: Semantic; dark: Semantic }> = {
  deuteranopia: {
    light: { success: "#0072b2", danger: "#d55e00", warn: "#8a6d00", mention: "#cc79a7" },
    dark: { success: "#56b4e9", danger: "#e69f00", warn: "#f0e442", mention: "#cc79a7" },
  },
  protanopia: {
    light: { success: "#0072b2", danger: "#b3590a", warn: "#7a6a00", mention: "#cc79a7" },
    dark: { success: "#56b4e9", danger: "#f0a030", warn: "#f0e442", mention: "#e0a0c8" },
  },
  tritanopia: {
    light: { success: "#00796b", danger: "#c62828", warn: "#b45309", mention: "#8e24aa" },
    dark: { success: "#4db6ac", danger: "#ef5350", warn: "#ffa726", mention: "#ce93d8" },
  },
};

export function colorBlindVariables(mode: string, dark: boolean): Record<string, string> {
  if (!own(CB, mode)) return {};
  const s = CB[mode as keyof typeof CB][dark ? "dark" : "light"];
  return {
    ...familyVars("emerald", s.success, dark),
    ...familyVars("red", s.danger, dark),
    ...familyVars("amber", s.warn, dark),
    "--mention": s.mention,
  };
}

export { MENTION_ALPHA };
