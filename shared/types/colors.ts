const DARK_INK = "#1c1917";

function channel(c: number): number {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}
function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function toHex([r, g, b]: [number, number, number]): string {
  return (
    "#" +
    [r, g, b]
      .map((v) =>
        Math.round(Math.min(255, Math.max(0, v)))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

/** Mixes a color toward white (dark backgrounds) or black (light ones) until it's readable on `background`. */
function readableOn(hex: string, background: string, target = 4.5): string {
  if (contrast(hex, background) >= target) return hex;
  const towardWhite = luminance(background) < 0.2;
  const base = rgb(hex);
  for (let t = 0.05; t <= 1; t += 0.05) {
    const mixed = base.map((c) => (towardWhite ? c + (255 - c) * t : c * (1 - t))) as [number, number, number];
    const out = toHex(mixed);
    if (contrast(out, background) >= target) return out;
  }
  return towardWhite ? "#ffffff" : "#000000";
}

/**
 * Every color comes with the text colors that stay readable with it:
 *  - `ink`:     text drawn ON the color (white on deep colors, dark on light ones)
 *  - `onLight`: the color used as text on a light background
 *  - `onDark`:  the color used as text on a dark background
 * All pairs meet WCAG AA (4.5:1) — checked by a script against white and zinc-900.
 */
interface PaletteColor {
  label: string;
  hex: string;
  ink: string;
  onLight: string;
  onDark: string;
}

export const PALETTE = {
  // Deep colors (white text)
  red: { label: "Red", hex: "#dc2626", ink: "#ffffff", onLight: "#dc2626", onDark: "#fca5a5" },
  rose: { label: "Rose", hex: "#e11d48", ink: "#ffffff", onLight: "#e11d48", onDark: "#fda4af" },
  pink: { label: "Pink", hex: "#db2777", ink: "#ffffff", onLight: "#db2777", onDark: "#f9a8d4" },
  fuchsia: { label: "Fuchsia", hex: "#a21caf", ink: "#ffffff", onLight: "#a21caf", onDark: "#f0abfc" },
  purple: { label: "Purple", hex: "#9333ea", ink: "#ffffff", onLight: "#9333ea", onDark: "#d8b4fe" },
  violet: { label: "Violet", hex: "#7c3aed", ink: "#ffffff", onLight: "#7c3aed", onDark: "#c4b5fd" },
  indigo: { label: "Indigo", hex: "#4f46e5", ink: "#ffffff", onLight: "#4f46e5", onDark: "#a5b4fc" },
  blue: { label: "Blue", hex: "#2563eb", ink: "#ffffff", onLight: "#2563eb", onDark: "#93c5fd" },
  sky: { label: "Ocean", hex: "#0369a1", ink: "#ffffff", onLight: "#0369a1", onDark: "#7dd3fc" },
  cyan: { label: "Cyan", hex: "#0e7490", ink: "#ffffff", onLight: "#0e7490", onDark: "#67e8f9" },
  teal: { label: "Teal", hex: "#0f766e", ink: "#ffffff", onLight: "#0f766e", onDark: "#5eead4" },
  emerald: { label: "Emerald", hex: "#047857", ink: "#ffffff", onLight: "#047857", onDark: "#6ee7b7" },
  green: { label: "Green", hex: "#15803d", ink: "#ffffff", onLight: "#15803d", onDark: "#86efac" },
  orange: { label: "Orange", hex: "#c2410c", ink: "#ffffff", onLight: "#c2410c", onDark: "#fdba74" },
  coffee: { label: "Coffee", hex: "#7c4a2d", ink: "#ffffff", onLight: "#7c4a2d", onDark: "#e7c9a9" },
  slate: { label: "Graphite", hex: "#334155", ink: "#ffffff", onLight: "#334155", onDark: "#cbd5e1" },
  // Light colors (dark text)
  yellow: { label: "Yellow", hex: "#facc15", ink: DARK_INK, onLight: "#a16207", onDark: "#fde047" },
  amber: { label: "Amber", hex: "#f59e0b", ink: DARK_INK, onLight: "#b45309", onDark: "#fcd34d" },
  lime: { label: "Lime", hex: "#a3e635", ink: "#1a2e05", onLight: "#4d7c0f", onDark: "#bef264" },
  mint: { label: "Mint", hex: "#6ee7b7", ink: "#022c22", onLight: "#047857", onDark: "#6ee7b7" },
  babyblue: { label: "Baby blue", hex: "#7dd3fc", ink: "#082f49", onLight: "#0369a1", onDark: "#7dd3fc" },
  lavender: { label: "Lavender", hex: "#c4b5fd", ink: "#2e1065", onLight: "#6d28d9", onDark: "#c4b5fd" },
  blush: { label: "Blush", hex: "#f9a8d4", ink: "#500724", onLight: "#be185d", onDark: "#f9a8d4" },
  peach: { label: "Peach", hex: "#fdba74", ink: "#431407", onLight: "#c2410c", onDark: "#fdba74" },
  sand: { label: "Sand", hex: "#e7d7b8", ink: "#3b2a12", onLight: "#92400e", onDark: "#e7d7b8" },
  // More deep colors (white text)
  navy: { label: "Navy", hex: "#1e3a8a", ink: "#ffffff", onLight: "#1e3a8a", onDark: "#93c5fd" },
  plum: { label: "Plum", hex: "#86198f", ink: "#ffffff", onLight: "#86198f", onDark: "#f0abfc" },
  olive: { label: "Olive", hex: "#4d7c0f", ink: "#ffffff", onLight: "#4d7c0f", onDark: "#bef264" },
} as const satisfies Record<string, PaletteColor>;

export type ColorName = keyof typeof PALETTE;

/** A custom color picked with the color picker. */
type HexColor = `#${string}`;

/** App color: a palette color or any custom color. */
export type AccentColor = ColorName | HexColor;

/** One definition of "#rrggbb" for the app and the Worker (case-insensitive). */
export const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

export function isHexColor(v: unknown): v is HexColor {
  return typeof v === "string" && HEX_COLOR_RE.test(v);
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Palette entry for any color: picks readable text colors automatically for custom ones. */
export function colorInfo(color: AccentColor): PaletteColor {
  if (isHexColor(color)) {
    const ink = contrast(color, "#ffffff") >= contrast(color, DARK_INK) ? "#ffffff" : DARK_INK;
    return {
      label: "Custom",
      hex: color,
      ink,
      onLight: readableOn(color, "#ffffff"),
      onDark: readableOn(color, "#18181b"),
    };
  }
  return PALETTE[color in PALETTE ? color : "indigo"];
}

/** Gradient bubbles (bubbles only — the app color is always a solid color). */
interface BubbleGradient {
  label: string;
  from: string;
  to: string;
  ink: string;
}

export const GRADIENTS = {
  "g-sunset": { label: "Sunset", from: "#c2410c", to: "#be185d", ink: "#ffffff" },
  "g-berry": { label: "Berry", from: "#be185d", to: "#7e22ce", ink: "#ffffff" },
  "g-ocean": { label: "Deep sea", from: "#0369a1", to: "#4338ca", ink: "#ffffff" },
  "g-aurora": { label: "Aurora", from: "#0f766e", to: "#1d4ed8", ink: "#ffffff" },
  "g-forest": { label: "Forest", from: "#15803d", to: "#0f766e", ink: "#ffffff" },
  "g-fire": { label: "Fire", from: "#b91c1c", to: "#c2410c", ink: "#ffffff" },
  "g-night": { label: "Night", from: "#1e1b4b", to: "#6d28d9", ink: "#ffffff" },
  "g-candy": { label: "Cotton candy", from: "#f9a8d4", to: "#c4b5fd", ink: "#3b0764" },
  "g-peachy": { label: "Peachy", from: "#fed7aa", to: "#fbcfe8", ink: "#431407" },
  "g-citrus": { label: "Citrus", from: "#fde047", to: "#86efac", ink: "#14532d" },
  "g-tropical": { label: "Tropical", from: "#0e7490", to: "#15803d", ink: "#ffffff" },
  "g-dusk": { label: "Dusk", from: "#9a3412", to: "#4c1d95", ink: "#ffffff" },
  "g-lagoon": { label: "Lagoon", from: "#0369a1", to: "#0f766e", ink: "#ffffff" },
  "g-gold": { label: "Gold", from: "#facc15", to: "#fb923c", ink: "#3b1d06" },
  "g-rosegold": { label: "Rose gold", from: "#fda4af", to: "#fcd34d", ink: "#4c0519" },
  "g-mono": { label: "Mono", from: "#3f3f46", to: "#18181b", ink: "#ffffff" },
} as const satisfies Record<string, BubbleGradient>;

export type GradientName = keyof typeof GRADIENTS;

export type BubbleStyle = ColorName | GradientName | HexColor;

/** What a bubble style looks like: a CSS background, readable text, and a solid fallback color. */
export function bubbleLook(style: BubbleStyle): { background: string; ink: string; solid: string } {
  if (isHexColor(style)) {
    const c = colorInfo(style);
    return { background: c.hex, ink: c.ink, solid: c.hex };
  }
  if (style in GRADIENTS) {
    const g = GRADIENTS[style as GradientName];
    return { background: `linear-gradient(135deg, ${g.from}, ${g.to})`, ink: g.ink, solid: g.to };
  }
  const c = PALETTE[(style as ColorName) in PALETTE ? (style as ColorName) : "indigo"];
  return { background: c.hex, ink: c.ink, solid: c.hex };
}

export function isColorName(v: unknown): v is ColorName {
  return typeof v === "string" && Object.hasOwn(PALETTE, v);
}

export function isAccentColor(v: unknown): v is AccentColor {
  return isColorName(v) || isHexColor(v);
}

export function isBubbleStyle(v: unknown): v is BubbleStyle {
  return isColorName(v) || isHexColor(v) || (typeof v === "string" && Object.hasOwn(GRADIENTS, v));
}
