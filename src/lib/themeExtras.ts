import type { SettingValue } from "../../shared/settings";
import {
  colorBlindVariables,
  isAllowedVar,
  OUTPUT_VARS,
  parseThemeJson,
  themeVariables,
  type ThemeDef,
} from "../../shared/theme/schema";
import { intlLocale, setNumbering } from "../i18n/core";
import { setRegion } from "./format";
import { setOverlay } from "./theme";

/**
 * The accessibility, custom-theme, colour-blind and region half of src/lib/theme.ts. A lazy chunk (loaded right after
 * the first paint, which public/theme-init.js already did from the saved look), so none of this is in the main bundle.
 * It reads the settings store, turns the extra settings into an Overlay for theme.ts and pushes the region settings
 * into the formatters.
 */

/**
 * Defaults of the settings used here, copied so the registry stays out of this chunk; a test checks they equal the
 * registry's.
 */
export const EXTRA_DEFAULTS = {
  customTheme: "",
  highContrast: false,
  reduceMotion: "system",
  largerTargets: false,
  focusRingStyle: "default",
  colorBlindPalette: "off",
  sidebarWidth: 100,
  serverRailSize: "medium",
  fontSizeChat: 14,
  lineHeight: "default",
  letterSpacing: "default",
  dyslexiaSpacing: false,
  emojiSize: 100,
  codeFont: "default",
  timeZone: "auto",
  firstDayOfWeek: "auto",
  numberFormat: "auto",
  dateFormat: "auto",
  lowPowerMode: false,
  experimentalFlags: [] as string[],
} satisfies Record<string, SettingValue>;
type Key = keyof typeof EXTRA_DEFAULTS;
export type Extras = Partial<Record<Key, SettingValue>>;
const KEYS = Object.keys(EXTRA_DEFAULTS) as Key[];
const ex = (x: Extras, key: Key): SettingValue => x[key] ?? EXTRA_DEFAULTS[key];

const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
/** `?safe-theme` ignores the saved custom theme (and public/theme-init.js skips the saved look): a way out of a bad theme. */
const SAFE_MODE = /[?&]safe-theme\b/.test(location.search);

/** The saved custom theme, unless safe mode is on or the stored text is not a valid theme (re-validated on every apply). */
export const customThemeOf = (x: Extras): ThemeDef | null => (SAFE_MODE ? null : parseThemeJson(ex(x, "customTheme")));

export function reducedMotion(x: Extras): boolean {
  const r = ex(x, "reduceMotion");
  return ex(x, "lowPowerMode") === true || r === "on" || (r === "system" && motion.matches);
}

/** Enum settings whose values live in index.css as [data-*] rules (nothing user-supplied reaches CSS). */
const word = (v: SettingValue, off: string) =>
  typeof v === "string" && /^[a-z]{1,16}$/.test(v) && v !== off ? v : undefined;

/** Every extra variable for one mode, in the order they must win: plain, custom theme, colour-blind palette. */
export function extraVariables(x: Extras, dark: boolean, custom: ThemeDef | null): Record<string, string> {
  const out: Record<string, string> = {
    "--guild-font": `${Number(ex(x, "fontSizeChat"))}px`,
    "--emoji-scale": String(Number(ex(x, "emojiSize")) / 100),
    "--sidebar-scale": String(Number(ex(x, "sidebarWidth")) / 100),
  };
  const guarded = (vars: Record<string, string>) => {
    for (const [k, v] of Object.entries(vars)) if (isAllowedVar(k, v)) out[k] = v;
  };
  if (custom) guarded(themeVariables(custom));
  guarded(colorBlindVariables(String(ex(x, "colorBlindPalette")), dark));
  return out;
}

/** Data attributes on <html> that index.css reacts to. `undefined` removes the attribute. */
export function extraAttributes(x: Extras, custom: ThemeDef | null): Record<string, string | undefined> {
  const focus = ex(x, "focusRingStyle");
  const raw = ex(x, "experimentalFlags");
  const flags = Array.isArray(raw) ? raw.filter((f) => typeof f === "string" && /^[A-Za-z]{1,32}$/.test(f)) : [];
  return {
    "data-contrast": ex(x, "highContrast") === true ? "high" : undefined,
    "data-targets": ex(x, "largerTargets") === true ? "large" : undefined,
    "data-focus": focus === "thick" || focus === "double" ? focus : undefined,
    "data-dyslexia": ex(x, "dyslexiaSpacing") === true ? "on" : undefined,
    "data-lowpower": ex(x, "lowPowerMode") === true ? "on" : undefined,
    "data-exp": flags.length ? flags.join(" ") : undefined,
    "data-lh": word(ex(x, "lineHeight"), "default"),
    "data-ls": word(ex(x, "letterSpacing"), "default"),
    "data-rail": word(ex(x, "serverRailSize"), "medium"),
    "data-code": word(ex(x, "codeFont"), "default"),
    "data-custom-theme": custom ? "on" : undefined,
  };
}

/** Region settings are not CSS: they steer date, time and number formatting. */
const ORDER: Record<string, (y: string, m: string, d: string) => string[]> = {
  dmy: (y, m, d) => [d, m, y],
  mdy: (y, m, d) => [m, d, y],
  ymd: (y, m, d) => [y, m, d],
};

/** 22/12/2026, 12/22/2026 or 2026-12-22 (digits in the language's numbering system); without the year when asked. */
const numericDate =
  (order: string) =>
  (iso: string, withYear: boolean): string => {
    const [y, m, d] = iso.split("-");
    const parts = ORDER[order](y, m, d).filter((p) => withYear || p !== y);
    return parts.join(order === "ymd" ? "-" : "/").replace(/\d/g, (c) => Number(c).toLocaleString(intlLocale()));
  };

function applyRegion(x: Extras) {
  const order = String(ex(x, "dateFormat"));
  setRegion({
    timeZone: String(ex(x, "timeZone")),
    firstDay: String(ex(x, "firstDayOfWeek")),
    numeric: Object.hasOwn(ORDER, order) ? numericDate(order) : null,
  });
  const n = ex(x, "numberFormat");
  setNumbering(n === "latn" || n === "arab" ? n : "auto");
}

const OWNED = [...OUTPUT_VARS, "--guild-font", "--emoji-scale", "--sidebar-scale"];

let store: import("./settingsStore").SettingsStore | null = null;
let loading: Promise<void> = Promise.resolve();
let last = "";

/** The resolved registry values this module cares about (account, then device layer on top). */
function readExtras(): Extras {
  const r = store!.resolved();
  return Object.fromEntries(KEYS.map((k) => [k, r[k]?.value])) as Extras;
}

/** Recomputes the overlay (and region) from the store, or from `forced` values (tests). */
export function refresh(forced?: Record<string, unknown>): Promise<void> {
  loading = loading.then(async () => {
    if (!store && !forced) store = (await import("./settingsStore")).settingsStore();
    const x = (forced as Extras | undefined) ?? readExtras();
    applyRegion(x);
    const key = JSON.stringify([x, motion.matches]);
    if (key === last) return;
    last = key;
    const custom = customThemeOf(x);
    setOverlay({
      dark: custom ? custom.base === "dark" : undefined,
      vars: (dark) => extraVariables(x, dark, custom),
      owned: OWNED,
      attrs: extraAttributes(x, custom),
      motionOff: reducedMotion(x),
      surface: custom?.colors.surface,
    });
  });
  return loading;
}

let started = false;
/** Wires the store subscription and the reduced-motion media query (once). */
export function start(settings: () => unknown) {
  if (started) return;
  started = true;
  void import("./settingsStore").then((m) => {
    store = m.settingsStore();
    store.subscribe(() => settings() && void refresh());
  });
  motion.addEventListener("change", () => void refresh());
}

/** Resolves when every queued refresh has been applied. */
export const settled = (): Promise<void> => loading;
