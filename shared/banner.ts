/**
 * Profile banners. Stored as one short string in `banner_color`:
 *   `#rrggbb`                  a solid colour
 *   `live:<preset>[:<motion>]` an animated gradient from the built-in set
 *   `live:#aaa:#bbb[:<motion>]` an animated gradient between two colours of your own
 * Only these forms are ever stored or drawn, so a banner can never inject CSS.
 */
export const BANNER_PRESETS: Record<string, readonly [string, string, string]> = {
  aurora: ["#22d3ee", "#6366f1", "#a855f7"],
  sunset: ["#f97316", "#ec4899", "#7c3aed"],
  ocean: ["#0ea5e9", "#2563eb", "#1e3a8a"],
  ember: ["#facc15", "#ef4444", "#7f1d1d"],
  neon: ["#22c55e", "#06b6d4", "#d946ef"],
  candy: ["#f9a8d4", "#c4b5fd", "#7dd3fc"],
  forest: ["#4ade80", "#15803d", "#064e3b"],
  galaxy: ["#312e81", "#6d28d9", "#be185d"],
  mono: ["#52525b", "#27272a", "#71717a"],
  gold: ["#fde047", "#d97706", "#92400e"],
};
export const BANNER_MOTIONS = ["flow", "pulse", "shimmer", "still"] as const;
export type BannerMotion = (typeof BANNER_MOTIONS)[number];
export const DEFAULT_MOTION: BannerMotion = "flow";

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/;
const isMotion = (s: string | undefined): s is BannerMotion => !!s && (BANNER_MOTIONS as readonly string[]).includes(s);

export type Banner = { kind: "solid"; color: string } | { kind: "live"; colors: string[]; motion: BannerMotion };

/** The banner a stored (or typed) string means, or null when it is not one of the allowed forms. */
export function parseBanner(raw: string | null | undefined): Banner | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const s = raw.toLowerCase();
  if (HEX.test(s)) return { kind: "solid", color: s };
  const p = s.split(":");
  if (p[0] !== "live") return null;
  if (p.length >= 2 && p[1] && Object.hasOwn(BANNER_PRESETS, p[1]) && p.length <= 3) {
    if (p[2] !== undefined && !isMotion(p[2])) return null;
    return { kind: "live", colors: [...BANNER_PRESETS[p[1]]!], motion: (p[2] as BannerMotion) ?? DEFAULT_MOTION };
  }
  if (p.length >= 3 && p.length <= 4 && HEX.test(p[1]!) && HEX.test(p[2]!)) {
    if (p[3] !== undefined && !isMotion(p[3])) return null;
    return { kind: "live", colors: [p[1]!, p[2]!], motion: (p[3] as BannerMotion) ?? DEFAULT_MOTION };
  }
  return null;
}

/** The canonical stored form, or null for anything not allowed. */
export function cleanBanner(raw: string): string | null {
  const b = parseBanner(raw);
  return b ? raw.toLowerCase() : null;
}

/** CSS for the banner: a background value and the animation class (empty for solid and still). */
export function bannerStyle(b: Banner): { background: string; className: string; size?: string } {
  if (b.kind === "solid") return { background: b.color, className: "" };
  const stops = [...b.colors, b.colors[0]!].join(", ");
  return {
    background: `linear-gradient(120deg, ${stops})`,
    size: "300% 300%",
    className: b.motion === "still" ? "" : `banner-live banner-${b.motion}`,
  };
}
