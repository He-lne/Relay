import { contrastRatio, normalizeHex } from "../../shared/theme/contrast";

/** Neutral banner when someone has not picked a colour. */
export const DEFAULT_BANNER = "#52525b";

/** A usable #rrggbb or the fallback (never passes unvalidated text into a style). */
export const safeHex = (v: string | null | undefined, fallback: string): string => normalizeHex(v) ?? fallback;

/** Black or white, whichever reads better on `bg`. */
export function readableOn(bg: string): "#000000" | "#ffffff" {
  const b = safeHex(bg, DEFAULT_BANNER);
  return contrastRatio(b, "#ffffff") >= contrastRatio(b, "#000000") ? "#ffffff" : "#000000";
}

/** `color` for text on `surface` when it reaches `min`:1 (WCAG AA for normal text is 4.5), else `fallback`. */
export function legibleOn(color: string | null | undefined, surface: string, fallback: string, min = 4.5): string {
  const c = normalizeHex(color);
  return c && contrastRatio(c, safeHex(surface, "#ffffff")) >= min ? c : fallback;
}

/** Black or white, whichever keeps the best worst-case contrast over every stop of a gradient. */
export function readableOnAll(colors: string[]): "#000000" | "#ffffff" {
  const cs = colors.map((c) => safeHex(c, DEFAULT_BANNER));
  const worst = (ink: string) => Math.min(...cs.map((c) => contrastRatio(c, ink)));
  return worst("#ffffff") >= worst("#000000") ? "#ffffff" : "#000000";
}
