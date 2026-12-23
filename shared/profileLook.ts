/**
 * A profile's "look": name style, avatar frame and shape, card layout and tint, and up to four links.
 * Stored as one short JSON string in `users.profile_look`. Like banners (shared/banner.ts) only allowlisted values are
 * ever stored or drawn, so a look can never inject CSS or script. The Worker (authoritative) and the client share this file.
 */
import { BANNER_PRESETS, cleanBanner } from "./banner";

export const NAME_FONTS = ["sans", "serif", "mono", "round", "hand"] as const;
export const NAME_FX = ["none", "glow", "shadow", "shimmer"] as const;
export const FRAMES = ["none", "ring", "neon", "gold", "rainbow", "dashed", "double", "pulse"] as const;
export const SHAPES = ["circle", "squircle", "rounded", "hex"] as const;
export const LAYOUTS = ["classic", "centered", "compact", "wide"] as const;

export type NameFont = (typeof NAME_FONTS)[number];
export type NameFx = (typeof NAME_FX)[number];
export type Frame = (typeof FRAMES)[number];
export type Shape = (typeof SHAPES)[number];
export type Layout = (typeof LAYOUTS)[number];

/** `none` = the normal text colour; a gradient has two or three hex stops (a preset name expands to its stops). */
export type NameColor = { kind: "none" } | { kind: "solid"; color: string } | { kind: "gradient"; colors: string[] };

export interface ProfileLink {
  label: string;
  url: string;
}

export interface Look {
  font: NameFont;
  color: NameColor;
  fx: NameFx;
  frame: Frame;
  shape: Shape;
  layout: Layout;
  /** Card background tint (hex), or null for the app surface. */
  card: string | null;
  links: ProfileLink[];
}

export const EMPTY_LOOK: Look = {
  font: "sans",
  color: { kind: "none" },
  fx: "none",
  frame: "none",
  shape: "circle",
  layout: "classic",
  card: null,
  links: [],
};

/** Stored size cap (characters). */
export const LOOK_MAX = 900;
export const LINKS_MAX = 4;
export const LINK_LABEL_MAX = 24;
export const LINK_URL_MAX = 120;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/;
const hex = (v: unknown): string | null =>
  typeof v === "string" && HEX.test(v.toLowerCase()) ? v.toLowerCase() : null;
const pick = <T extends string>(list: readonly T[], v: unknown, fallback: T): T =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : fallback;

function cleanColor(v: unknown): NameColor {
  // Already a NameColor (cleanLook is idempotent): re-encode it and validate through the string path.
  if (v && typeof v === "object") return cleanColor(colorToString(v as NameColor));
  if (typeof v !== "string") return { kind: "none" };
  const s = v.toLowerCase();
  const solid = hex(s);
  if (solid) return { kind: "solid", color: solid };
  const p = s.split(":");
  if (p[0] === "p" && p.length === 2 && Object.hasOwn(BANNER_PRESETS, p[1]!))
    return { kind: "gradient", colors: [...BANNER_PRESETS[p[1]!]!] };
  if (p[0] === "g" && p.length >= 3 && p.length <= 4) {
    const stops = p.slice(1).map(hex);
    if (stops.every((x): x is string => !!x)) return { kind: "gradient", colors: stops };
  }
  return { kind: "none" };
}

const colorToString = (c: NameColor): string | undefined =>
  c.kind === "solid" && typeof c.color === "string"
    ? c.color
    : c.kind === "gradient" && Array.isArray(c.colors) && c.colors.every((x) => typeof x === "string")
      ? `g:${c.colors.join(":")}`
      : undefined;

/** A link the profile may show: https, a real host, no credentials, no control characters. */
export function cleanLinkUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > LINK_URL_MAX) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f-\u009f]/.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) return null;
  return u.href.length <= LINK_URL_MAX ? u.href : null;
}

/** Any input -> a valid look (unknown keys and values dropped). */
export function cleanLook(raw: unknown): Look {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const links: ProfileLink[] = [];
  if (Array.isArray(o.links)) {
    for (const l of o.links) {
      if (links.length >= LINKS_MAX) break;
      const r = l as Record<string, unknown> | null;
      const url = cleanLinkUrl(r?.url);
      // eslint-disable-next-line no-control-regex
      const label =
        typeof r?.label === "string"
          ? r.label
              .replace(/[\u0000-\u001f\u007f-\u009f\u034f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
              .trim()
          : "";
      if (url && label && [...label].length <= LINK_LABEL_MAX) links.push({ label, url });
    }
  }
  return {
    font: pick(NAME_FONTS, o.font, "sans"),
    color: cleanColor(o.color),
    fx: pick(NAME_FX, o.fx, "none"),
    frame: pick(FRAMES, o.frame, "none"),
    shape: pick(SHAPES, o.shape, "circle"),
    layout: pick(LAYOUTS, o.layout, "classic"),
    card: hex(o.card),
    links,
  };
}

/** Compact stored form: only non-default fields. */
export function serializeLook(look: Look): string {
  const o: Record<string, unknown> = {};
  if (look.font !== "sans") o.font = look.font;
  const c = colorToString(look.color);
  if (c) o.color = c;
  if (look.fx !== "none") o.fx = look.fx;
  if (look.frame !== "none") o.frame = look.frame;
  if (look.shape !== "circle") o.shape = look.shape;
  if (look.layout !== "classic") o.layout = look.layout;
  if (look.card) o.card = look.card;
  if (look.links.length) o.links = look.links;
  return JSON.stringify(o);
}

/** The look a stored string means (the empty look for anything missing, oversized or malformed). */
export function parseLook(raw: string | null | undefined): Look {
  if (typeof raw !== "string" || raw.length > LOOK_MAX) return EMPTY_LOOK;
  try {
    return cleanLook(JSON.parse(raw));
  } catch {
    return EMPTY_LOOK;
  }
}

export const isDefaultLook = (l: Look) => serializeLook(cleanLook(l)) === "{}";

/** The canonical stored string for a client value, or null when the look is the default (clears the column). */
export function storableLook(raw: unknown): string | null {
  const s = serializeLook(cleanLook(raw));
  return s === "{}" ? null : s;
}

// ---------- Share code: banner + accent + look (never links) as one short string ----------

const b64 = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64 = (s: string) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

export interface Shareable {
  banner: string | null;
  accent: string | null;
  look: Look;
}

export function encodeShareCode(s: Shareable): string {
  const l = cleanLook({ ...s.look, links: [] });
  return `RLK1-${b64(JSON.stringify({ b: s.banner ?? undefined, a: s.accent ?? undefined, l: JSON.parse(serializeLook(l)) }))}`;
}

export function decodeShareCode(code: string): Shareable | null {
  const m = /^RLK1-([A-Za-z0-9_-]{1,1200})$/.exec(code.trim());
  if (!m) return null;
  try {
    const o = JSON.parse(unb64(m[1]!)) as { b?: unknown; a?: unknown; l?: unknown };
    return {
      banner: typeof o.b === "string" ? cleanBanner(o.b) : null,
      accent: hex(o.a),
      look: cleanLook({ ...(o.l as object), links: [] }),
    };
  } catch {
    return null;
  }
}
