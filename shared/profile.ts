/**
 * Profile and nickname text rules, shared by the Worker (authoritative) and the client (convenience pre-checks).
 * Pure functions, no DOM, no Worker APIs.
 */

export const PROFILE_LIMITS = {
  /** Characters (UTF-16 units, as before). */
  bioMax: 300,
  pronounsMax: 24,
  /** Code points, as before. */
  statusTextMax: 70,
  /** UTF-16 units: a ZWJ family emoji is ~11, flags 4; this leaves room for skin tones without allowing chains. */
  statusEmojiMaxUnits: 16,
  nicknameMax: 32,
  /** statusExpiresAt must be in the future and at most this far ahead. */
  statusMaxMs: 30 * 24 * 60 * 60 * 1000,
} as const;

/** Nickname rate limits (per actor, per guild, per hour). */
export const NICKNAME_RATE = { selfPerHour: 10, othersPerHour: 30 } as const;
/** Profile PATCH rate limit (per user per hour); settings-only PATCHes are not counted. */
export const PROFILE_PATCHES_PER_HOUR = 20;

/**
 * Invisible and direction-changing characters: C0/C1 controls, soft hyphen, Arabic letter mark, Mongolian vowel
 * separator, zero-width space/non-joiner, LRM/RLM, line/paragraph separators, bidi embeddings/overrides/isolates,
 * word joiner and invisible operators, BOM, interlinear annotation and tag characters.
 */
// eslint-disable-next-line no-control-regex
const HIDDEN =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]|\uDB40[\uDC00-\uDC7F]/g;
// Same, but keeping the zero-width joiner (needed inside emoji sequences) and newlines (bio).
// eslint-disable-next-line no-control-regex
const HIDDEN_KEEP_JOINER =
  /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B\u200C\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]|\uDB40[\uDC00-\uDC7F]/g;

/** One line of text: NFC, no hidden/bidi characters, whitespace collapsed, trimmed. */
export function cleanLine(raw: string): string {
  return raw.replace(HIDDEN, "").normalize("NFC").replace(HIDDEN, "").replace(/\s+/g, " ").trim();
}

/** Like cleanLine but keeps the zero-width joiner so emoji sequences survive (status text). */
export function cleanStatus(raw: string): string {
  return raw
    .replace(HIDDEN_KEEP_JOINER, "")
    .normalize("NFC")
    .replace(HIDDEN_KEEP_JOINER, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Multi-line text (bio): NFC, hidden characters removed, CRLF -> LF, at most one blank line in a row. */
export function cleanMultiline(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(HIDDEN_KEEP_JOINER, (c) => (c === "\u2028" || c === "\u2029" ? "\n" : ""))
    .normalize("NFC")
    .replace(HIDDEN_KEEP_JOINER, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Number of user-perceived characters (falls back to code points where Intl.Segmenter is missing). */
export function graphemeCount(s: string): number {
  const Seg = (
    Intl as unknown as { Segmenter?: new (l?: string, o?: object) => { segment(s: string): Iterable<unknown> } }
  ).Segmenter;
  if (!Seg) return [...s].length;
  let n = 0;
  for (const _ of new Seg(undefined, { granularity: "grapheme" }).segment(s)) n++;
  return n;
}

const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3/u;

/** A single emoji grapheme (ZWJ sequences, flags and keycaps allowed), at most statusEmojiMaxUnits long. */
export function isSingleEmoji(s: string): boolean {
  if (s.length === 0 || s.length > PROFILE_LIMITS.statusEmojiMaxUnits) return false;
  if (s.replace(HIDDEN_KEEP_JOINER, "") !== s) return false;
  return graphemeCount(s) === 1 && EMOJI_RE.test(s);
}

/** #rgb or #rrggbb, anchored. Returned lower-cased. */
export function cleanHex(s: string): string | null {
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s) ? s.toLowerCase() : null;
}

/** A few look-alike letters that NFKC does not fold (Cyrillic and Greek that read as Latin). */
const CONFUSABLES: Record<string, string> = {
  а: "a",
  в: "b",
  е: "e",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
  і: "i",
  ј: "j",
  ѕ: "s",
  ԁ: "d",
  ɡ: "g",
  ο: "o",
  ν: "v",
  ρ: "p",
  α: "a",
  ι: "i",
  κ: "k",
  τ: "t",
  υ: "u",
  χ: "x",
  ɩ: "i",
  ӏ: "l",
  l: "l",
  "1": "l",
  "0": "o",
};

/**
 * Comparison key for impersonation checks: NFKC (full-width, ligatures, compatibility forms), case folded,
 * accents and hidden characters removed, separators dropped, common Cyrillic/Greek look-alikes mapped to Latin,
 * and 0/1 treated as o/l.
 */
export function foldName(s: string): string {
  const base = s
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(HIDDEN, "")
    .replace(/[\s_.\-'`·•]+/g, "");
  // Capital I, lowercase l and | look alike in many fonts: one class, for collision checks only.
  return [...base]
    .map((c) => CONFUSABLES[c] ?? c)
    .join("")
    .replace(/[i|]/g, "l");
}
