/** WCAG 2.x colour maths (pure, no DOM). Hex only: #rgb or #rrggbb. */

export const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** "#abc" and "#AABBCC" both become "#aabbcc"; anything else is null. */
export function normalizeHex(v: unknown): string | null {
  if (typeof v !== "string" || !HEX_RE.test(v)) return null;
  const h = v.slice(1).toLowerCase();
  return "#" + (h.length === 3 ? [...h].map((c) => c + c).join("") : h);
}

export type Rgb = readonly [number, number, number];

export function toRgb(hex: string): Rgb {
  const h = normalizeHex(hex) ?? "#000000";
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

export function toHex([r, g, b]: Rgb): string {
  const c = (n: number) =>
    Math.round(Math.min(255, Math.max(0, n)))
      .toString(16)
      .padStart(2, "0");
  return "#" + c(r) + c(g) + c(b);
}

/** `t` of `b` mixed into `a` (0 = a, 1 = b). */
export function mixHex(a: string, b: string, t: number): string {
  const x = toRgb(a);
  const y = toRgb(b);
  return toHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const lin = toRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

/** WCAG contrast ratio, 1 to 21 (order of the two colours does not matter). */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Below this a theme cannot be saved; below WARN_RATIO it is saved with a warning. */
export const MIN_RATIO = 3;
export const WARN_RATIO = 4.5;

export interface ThemeColors {
  accent: string;
  accent2: string;
  bg: string;
  surface: string;
  text: string;
  muted: string;
  link: string;
  danger: string;
  mention: string;
}

export interface ContrastIssue {
  /** Foreground token, e.g. "muted". */
  fg: keyof ThemeColors;
  /** Background token ("mention" means the mention highlight blended over the page). */
  bg: keyof ThemeColors;
  ratio: number;
}

/** Share of the mention colour in the highlight drawn behind a mention (see .mention-hl in index.css). */
export const MENTION_ALPHA = 0.4;

const TEXT_ON_BG: [keyof ThemeColors, keyof ThemeColors][] = [
  ["text", "bg"],
  ["text", "surface"],
  ["muted", "bg"],
  ["muted", "surface"],
  ["link", "bg"],
  ["link", "surface"],
  ["danger", "bg"],
  ["danger", "surface"],
  ["accent", "bg"],
];

/**
 * Every text token against the background it is drawn on. `errors` (< 3:1) block saving; `warnings` (< 4.5:1) only warn.
 * Mention text is `text` on the mention highlight blended over the page background.
 */
export function checkContrast(c: ThemeColors): { errors: ContrastIssue[]; warnings: ContrastIssue[] } {
  const errors: ContrastIssue[] = [];
  const warnings: ContrastIssue[] = [];
  const test = (fg: keyof ThemeColors, bg: keyof ThemeColors, fgHex: string, bgHex: string) => {
    const ratio = contrastRatio(fgHex, bgHex);
    if (ratio < MIN_RATIO) errors.push({ fg, bg, ratio });
    else if (ratio < WARN_RATIO) warnings.push({ fg, bg, ratio });
  };
  for (const [fg, bg] of TEXT_ON_BG) test(fg, bg, c[fg], c[bg]);
  test("text", "mention", c.text, mixHex(c.bg, c.mention, MENTION_ALPHA));
  return { errors, warnings };
}

/** Moves `fg` toward `toward` until it reaches `target` contrast on `bg` (used for the accent colour as text). */
export function readableOn(fg: string, bg: string, toward: string, target = WARN_RATIO): string {
  let out = fg;
  for (let i = 1; i <= 20 && contrastRatio(out, bg) < target; i++) out = mixHex(fg, toward, i / 20);
  return out;
}
