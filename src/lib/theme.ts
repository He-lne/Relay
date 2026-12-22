import { bubbleLook, colorInfo, FONTS, type Settings, type Theme } from "../../shared/types";
import { setTimeFormat } from "./format";

const STORAGE_KEY = "relay:appearance:v4";
const media = window.matchMedia("(prefers-color-scheme: dark)");

type Appearance = Pick<
  Settings,
  | "theme"
  | "lightTheme"
  | "darkTheme"
  | "accentColor"
  | "bubbleColor"
  | "wallpaper"
  | "uiScale"
  | "messageSize"
  | "font"
  | "bubbleRadius"
  | "density"
  | "chatWidth"
  | "avatarShape"
  | "timeFormat"
  | "animations"
>;
const KEYS: (keyof Appearance)[] = [
  "theme",
  "lightTheme",
  "darkTheme",
  "accentColor",
  "bubbleColor",
  "wallpaper",
  "uiScale",
  "messageSize",
  "font",
  "bubbleRadius",
  "density",
  "chatWidth",
  "avatarShape",
  "timeFormat",
  "animations",
];

/**
 * What the accessibility, custom-theme and colour-blind settings add on top of the plain look. Computed by the lazy
 * themeExtras chunk (which also loads the settings store and applies the region settings); null until it has run.
 */
export interface Overlay {
  /** Forces dark or light (a custom theme has its own base mode). */
  dark?: boolean;
  /** Variables for one mode, appended after the base ones. Only whitelisted names (see shared/theme/schema). */
  vars(dark: boolean): Record<string, string>;
  /** Every variable name the overlay may ever set, so stale ones (painted by theme-init.js) get removed. */
  owned: readonly string[];
  /** Data attributes on <html>; undefined removes the attribute. */
  attrs: Record<string, string | undefined>;
  motionOff: boolean;
  /** Browser UI colour (custom theme surface). */
  surface?: string;
}

let current: Appearance | null = null;
let lastSettings: Settings | null = null;
let overlay: Overlay | null = null;
let extra: Promise<typeof import("./themeExtras")> | null = null;

/** Resolves once the lazy half has loaded and applied (tests wait for it). */
export const appearanceReady = async () => extra && (await extra).settled();

const DENSITY = {
  compact: { gap: "0.5rem", py: "0.3rem", px: "0.75rem", row: "0.375rem" },
  comfortable: { gap: "0.75rem", py: "0.5rem", px: "0.875rem", row: "0.625rem" },
  spacious: { gap: "1.125rem", py: "0.7rem", px: "1rem", row: "0.875rem" },
} as const;
const WIDTH = { narrow: "38rem", normal: "48rem", wide: "72rem" } as const;
const AVATAR = { circle: "9999px", rounded: "30%", square: "12%" } as const;

/** CSS variables for one mode. The pre-load script (public/theme-init.js) applies these too. */
function variables(a: Appearance, dark: boolean): Record<string, string> {
  const accent = colorInfo(a.accentColor);
  const bubble = bubbleLook(a.bubbleColor);
  const d = DENSITY[a.density] ?? DENSITY.comfortable;
  return {
    "--accent": accent.hex,
    "--accent-ink": accent.ink,
    "--accent-fg": dark ? accent.onDark : accent.onLight,
    "--bubble": bubble.solid,
    "--bubble-bg": bubble.background,
    "--bubble-ink": bubble.ink,
    "--font-sans": withArabicFallback((FONTS[a.font] ?? FONTS.system).stack),
    "--ui-scale": String((a.uiScale || 100) / 100),
    "--msg-size": `${a.messageSize || 15}px`,
    "--bubble-radius": `${a.bubbleRadius ?? 18}px`,
    "--group-gap": d.gap,
    "--bubble-py": d.py,
    "--bubble-px": d.px,
    "--row-py": d.row,
    "--chat-max": WIDTH[a.chatWidth] ?? WIDTH.normal,
    "--avatar-radius": AVATAR[a.avatarShape] ?? AVATAR.circle,
  };
}

/** Arabic-capable system fonts go before the generic family so Arabic text never falls to a random face. */
function withArabicFallback(stack: string): string {
  return stack.replace(
    /,\s*(sans-serif|serif|monospace)\s*$/,
    ', "Noto Sans Arabic", "Noto Naskh Arabic", Tajawal, Tahoma, $1',
  );
}

const isDark = (theme: Theme) => overlay?.dark ?? (theme === "dark" || (theme === "system" && media.matches));

const applied = new Set<string>();

const allVariables = (a: Appearance, dark: boolean) => ({ ...variables(a, dark), ...overlay?.vars(dark) });

function render() {
  const a = current;
  if (!a) return;
  const root = document.documentElement;
  // A saved look (colours, custom theme, colour-blind palette) is already painted by public/theme-init.js; do not flip it
  // to the plain look while the lazy half loads.
  if (!overlay && root.hasAttribute("data-boot")) return;
  const dark = isDark(a.theme);
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
  root.dataset.lightTheme = a.lightTheme;
  root.dataset.darkTheme = a.darkTheme;
  root.dataset.motion = a.animations && !overlay?.motionOff ? "on" : "off";
  const vars = allVariables(a, dark);
  for (const k of [...applied, ...(overlay?.owned ?? [])]) if (!(k in vars)) root.style.removeProperty(k);
  applied.clear();
  for (const [k, v] of Object.entries(vars)) {
    root.style.setProperty(k, v);
    applied.add(k);
  }
  for (const [k, v] of Object.entries(overlay?.attrs ?? {}))
    if (v === undefined) root.removeAttribute(k);
    else root.setAttribute(k, v);
  // Browser UI color (address bar on phones) follows the theme style.
  const surface =
    overlay?.surface ??
    getComputedStyle(root)
      .getPropertyValue(dark ? "--color-zinc-900" : "--color-white")
      .trim();
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", surface || (dark ? "#18181b" : "#ffffff"));
}

/** Remembers the look so the next page load starts with it. Only once the overlay is known, so nothing is lost. */
function persist() {
  const a = current;
  if (!a || !overlay) return;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        theme: overlay.dark === undefined ? a.theme : overlay.dark ? "dark" : "light",
        lightTheme: a.lightTheme,
        darkTheme: a.darkTheme,
        motion: a.animations && !overlay.motionOff ? "on" : "off",
        attrs: Object.fromEntries(Object.entries(overlay.attrs).filter(([, v]) => v !== undefined)),
        light: allVariables(a, false),
        dark: allVariables(a, true),
      }),
    );
  } catch {
    // storage unavailable (private mode) — fine
  }
}

/** Called by themeExtras whenever the extra settings change. */
export function setOverlay(next: Overlay) {
  overlay = next;
  document.documentElement.removeAttribute("data-boot");
  persist();
  render();
}

media.addEventListener("change", () => current?.theme === "system" && render());

/**
 * Applies the appearance now. `extras` (tests only) replaces the values read from the settings store.
 */
export function applyAppearance(settings: Settings, animate = false, extras?: Record<string, unknown>) {
  lastSettings = settings;
  setTimeFormat(settings.timeFormat);
  const next = Object.fromEntries(KEYS.map((k) => [k, settings[k]])) as Appearance;
  extra ??= import("./themeExtras").then((m) => (m.start(() => lastSettings), m));
  void extra.then((m) => m.refresh(extras));
  if (current && JSON.stringify(current) === JSON.stringify(next)) return;
  current = next;
  if (animate && next.animations && !overlay?.motionOff) {
    document.documentElement.classList.add("theme-transition");
    window.setTimeout(() => document.documentElement.classList.remove("theme-transition"), 250);
  }
  persist();
  render();
}
