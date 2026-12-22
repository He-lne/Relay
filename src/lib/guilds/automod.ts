import { AUTOMOD_LIMITS, type AutomodConfig } from "../../../shared/automod";

/**
 * Client-evaluated automod (Phase 8f). ADVISORY: the server never reads messages, so a modified client can skip
 * every rule here (the UI says so). Pure functions, no I/O, no user-built regular expressions: words compile to
 * exact lookups and `*` globs checked with indexOf (linear in the text), links use one fixed pattern, and the input
 * is cut to 4 KB before anything runs.
 */

export type Rule = "word" | "link" | "caps" | "repeat";
export interface Verdict {
  hit: boolean;
  rule?: Rule;
}

const NONE: Verdict = { hit: false };

/** Look-alikes people use to dodge a filter (digits, symbols, Cyrillic that looks Latin). */
const LOOKALIKE: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
  а: "a",
  е: "e",
  о: "o",
  р: "p",
  с: "c",
  х: "x",
  у: "y",
  і: "i",
  ѕ: "s",
  ј: "j",
};
const ZERO_WIDTH = /[\u00ad\u200b-\u200f\u2060\ufeff]/gu;
const MARKS = /\p{M}/gu;
const ARABIC_FOLD: Record<string, string> = { أ: "ا", إ: "ا", آ: "ا", ٱ: "ا", ى: "ي", ة: "ه", ـ: "" };

/**
 * One form for comparing: no zero-width characters, no accents or Arabic diacritics (so "Écoute" matches "ecoute"
 * and vowelled Arabic matches plain), Arabic letter variants folded, look-alikes mapped, lower case.
 */
export function fold(text: string, keepStar = false): string {
  let out = "";
  const src = text.slice(0, AUTOMOD_LIMITS.inputMax).normalize("NFKC").replace(ZERO_WIDTH, "");
  for (const ch of src.normalize("NFD").replace(MARKS, "").normalize("NFC").toLowerCase()) {
    const f = ARABIC_FOLD[ch] ?? LOOKALIKE[ch] ?? ch;
    out += keepStar || f !== "*" ? f : " ";
  }
  return out;
}

const TOKEN_SPLIT = /[^\p{L}\p{N}]+/u;
const TOKEN_MAX = 48;

interface Glob {
  segs: string[];
  start: boolean;
  end: boolean;
}
interface Compiled {
  exact: Set<string>;
  globs: Glob[];
  hosts: string[];
}
const cache = new WeakMap<AutomodConfig, Compiled>();

function compile(cfg: AutomodConfig): Compiled {
  let c = cache.get(cfg);
  if (c) return c;
  c = { exact: new Set(), globs: [], hosts: cfg.links.hosts.map((h) => h.toLowerCase()) };
  for (const w of cfg.words) {
    const f = fold(w, true).replace(/\s+/g, "");
    if (!f.replace(/\*/g, "")) continue; // a pattern of only stars would match everything
    if (!f.includes("*")) c.exact.add(f);
    else c.globs.push({ segs: f.split("*").filter(Boolean), start: !f.startsWith("*"), end: !f.endsWith("*") });
  }
  cache.set(cfg, c);
  return c;
}

/** `*` glob over one token: anchored ends, middle parts found in order with indexOf (linear, no backtracking). */
function globMatch(g: Glob, token: string): boolean {
  let pos = 0;
  const last = g.segs.length - 1;
  for (let i = 0; i <= last; i++) {
    const seg = g.segs[i];
    if (i === 0 && g.start) {
      if (!token.startsWith(seg)) return false;
      pos = seg.length;
    } else if (i === last && g.end) {
      return token.length - seg.length >= pos && token.endsWith(seg);
    } else {
      const at = token.indexOf(seg, pos);
      if (at < 0) return false;
      pos = at + seg.length;
    }
  }
  return true;
}

function hasBlockedWord(c: Compiled, text: string): boolean {
  if (!c.exact.size && !c.globs.length) return false;
  for (const raw of fold(text).split(TOKEN_SPLIT)) {
    if (!raw) continue;
    const token = raw.length > TOKEN_MAX ? raw.slice(0, TOKEN_MAX) : raw;
    if (c.exact.has(token)) return true;
    for (const g of c.globs) if (globMatch(g, token)) return true;
  }
  return false;
}

const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'\])}]+/giu;

/** Hosts of the web addresses in a text (scheme or `www.` required; bare "example.com" is not detected). */
export function linkHosts(text: string): string[] {
  const out: string[] = [];
  for (const m of text.slice(0, AUTOMOD_LIMITS.inputMax).matchAll(URL_RE)) {
    const rest = m[0].replace(/^https?:\/\//i, "");
    const authority = rest.split(/[/?#]/, 1)[0];
    const host = authority
      .slice(authority.lastIndexOf("@") + 1)
      .replace(/:\d*$/, "")
      .replace(/\.+$/, "")
      .toLowerCase();
    if (host) out.push(host);
  }
  return out;
}

const hostIn = (host: string, list: readonly string[]) => list.some((h) => host === h || host.endsWith("." + h));

const MENTION_TOKEN = /<[@#][^>]{0,60}>/gu;

function shouting(text: string, percent: number): boolean {
  let letters = 0;
  let upper = 0;
  for (const ch of text.slice(0, AUTOMOD_LIMITS.inputMax).replace(URL_RE, " ").replace(MENTION_TOKEN, " ")) {
    const up = ch.toUpperCase();
    if (up === ch.toLowerCase()) continue; // not a cased letter (digits, Arabic, symbols)
    letters++;
    if (ch === up) upper++;
  }
  return letters >= AUTOMOD_LIMITS.capsMinLetters && (upper * 100) / letters >= percent;
}

const RUN = 15;
const WORD_RUN = 6;

/** The same character 15 times in a row, or the same word 6 times in a row. */
function stutters(text: string): boolean {
  let run = 1;
  let prev = "";
  for (const ch of text.slice(0, AUTOMOD_LIMITS.inputMax)) {
    run = ch === prev && /\S/u.test(ch) ? run + 1 : 1;
    if (run >= RUN) return true;
    prev = ch;
  }
  let same = 1;
  let last = "";
  for (const w of fold(text).split(TOKEN_SPLIT)) {
    if (!w) continue;
    same = w === last ? same + 1 : 1;
    if (same >= WORD_RUN) return true;
    last = w;
  }
  return false;
}

/** What a sender's client remembers to spot "same message again": the folded text. */
export const repeatKey = (text: string): string => fold(text).split(TOKEN_SPLIT).filter(Boolean).join(" ");

/** `recent`: the sender's own previous messages (folded with `repeatKey`), newest last. Receivers pass none. */
export function evaluate(cfg: AutomodConfig, text: string, opts: { recent?: readonly string[] } = {}): Verdict {
  if (!text) return NONE;
  const c = compile(cfg);
  if (hasBlockedWord(c, text)) return { hit: true, rule: "word" };
  if (cfg.links.mode !== "off") {
    for (const h of linkHosts(text)) {
      const listed = hostIn(h, c.hosts);
      if (cfg.links.mode === "deny" ? listed : !listed) return { hit: true, rule: "link" };
    }
  }
  if (cfg.caps.on && shouting(text, cfg.caps.percent)) return { hit: true, rule: "caps" };
  if (cfg.repeat.on) {
    if (stutters(text)) return { hit: true, rule: "repeat" };
    const prev = opts.recent;
    const need = cfg.repeat.count - 1;
    if (prev && need > 0 && prev.length >= need) {
      const key = repeatKey(text);
      if (key && prev.slice(-need).every((p) => p === key)) return { hit: true, rule: "repeat" };
    }
  }
  return NONE;
}

/** Exempt by channel or by one of the author's roles. */
export const isExempt = (cfg: AutomodConfig, ctx: { roleIds: readonly string[]; channelId: string }): boolean =>
  cfg.exemptChannels.includes(ctx.channelId) || ctx.roleIds.some((r) => cfg.exemptRoles.includes(r));
