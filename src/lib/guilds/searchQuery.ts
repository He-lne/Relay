import type { MessageMentions } from "../../../shared/types/guilds";

/** What the index keeps for one message. Plain text, never ciphertext; lives on this device only. */
export interface IndexedMessage {
  guildId: string;
  channelId: string;
  id: number;
  authorId: string;
  text: string;
  createdAt: number;
  mentions: MessageMentions;
}

export type HasKind = "link" | "code" | "mention";

export interface ParsedQuery {
  /** Free-text terms; a message must contain every one (case-insensitive substring). */
  terms: string[];
  from: string[];
  in: string[];
  has: HasKind[];
  mentions: string[];
  /** createdAt must be < before (start of that UTC day). */
  before: number | null;
  /** createdAt must be >= after (end of that UTC day, so "after:D" means from the next day on). */
  after: number | null;
}

/** Lets the matcher turn ids into names without importing the store. */
export interface SearchContext {
  /** Every name a user goes by (username, display name). */
  namesOf(userId: string): string[];
  channelName(channelId: string): string;
}

export const MAX_RESULTS = 100;
const DAY = 86_400_000;
const HAS = new Set<string>(["link", "code", "mention"]);
const TOKEN = /(\w+):"([^"]*)"|"([^"]*)"|(\S+)/g;

function parseDate(v: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  // Reject 2026-02-31 style dates that Date.UTC would roll over.
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? ms : null;
}

const clean = (v: string) => v.replace(/^[@#]/, "").trim().toLowerCase();

export function parseQuery(input: string): ParsedQuery {
  const q: ParsedQuery = { terms: [], from: [], in: [], has: [], mentions: [], before: null, after: null };
  for (const m of input.matchAll(TOKEN)) {
    const [, op, quoted, phrase, word] = m;
    const free = (s: string) => {
      const v = s.trim().toLowerCase();
      if (v) q.terms.push(v);
    };
    if (op !== undefined || word !== undefined) {
      let name = op;
      let value = quoted;
      if (name === undefined) {
        const i = word.indexOf(":");
        if (i > 0 && /^\w+$/.test(word.slice(0, i))) {
          name = word.slice(0, i);
          value = word.slice(i + 1);
        }
      }
      if (name !== undefined && value !== undefined) {
        const key = name.toLowerCase();
        const v = clean(value);
        if (v && key === "from") q.from.push(v);
        else if (v && key === "in") q.in.push(v);
        else if (v && key === "mentions") q.mentions.push(v);
        else if (key === "has" && HAS.has(v)) q.has.push(v as HasKind);
        else if (key === "before" && parseDate(v) !== null) q.before = parseDate(v);
        else if (key === "after" && parseDate(v) !== null) q.after = parseDate(v)! + DAY;
        else free(word ?? `${name}:${value}`); // unknown operator or bad value: search it as plain text
        continue;
      }
    }
    free(phrase ?? word ?? "");
  }
  return q;
}

export const hasFilters = (q: ParsedQuery) =>
  q.terms.length + q.from.length + q.in.length + q.has.length + q.mentions.length > 0 ||
  q.before !== null ||
  q.after !== null;

const LINK = /https?:\/\/|www\./i;

export function matches(msg: IndexedMessage, q: ParsedQuery, ctx: SearchContext): boolean {
  if (q.before !== null && msg.createdAt >= q.before) return false;
  if (q.after !== null && msg.createdAt < q.after) return false;
  if (q.in.length) {
    const name = ctx.channelName(msg.channelId).toLowerCase();
    if (!q.in.every((c) => name.includes(c))) return false;
  }
  if (q.from.length) {
    const names = [msg.authorId, ...ctx.namesOf(msg.authorId)].map((n) => n.toLowerCase());
    if (!q.from.every((f) => names.some((n) => n.includes(f)))) return false;
  }
  for (const h of q.has) {
    const mm = msg.mentions;
    if (h === "link" && !LINK.test(msg.text)) return false;
    if (h === "code" && !msg.text.includes("`")) return false;
    if (h === "mention" && !(mm.users.length || mm.roles.length || mm.everyone)) return false;
  }
  for (const who of q.mentions) {
    const mm = msg.mentions;
    const hit =
      ((who === "everyone" || who === "here") && mm.everyone) ||
      mm.users.some((u) => u.toLowerCase() === who || ctx.namesOf(u).some((n) => n.toLowerCase().includes(who)));
    if (!hit) return false;
  }
  if (q.terms.length) {
    const text = msg.text.toLowerCase();
    if (!q.terms.every((t) => text.includes(t))) return false;
  }
  return true;
}

/** Run a query over a scanner (the cursor). Returns the newest MAX_RESULTS matches, newest first. */
export async function runSearch(
  scan: (visit: (m: IndexedMessage) => void) => Promise<void>,
  q: ParsedQuery,
  ctx: SearchContext,
  limit = MAX_RESULTS,
): Promise<IndexedMessage[]> {
  if (!hasFilters(q)) return [];
  let out: IndexedMessage[] = [];
  const byNewest = (a: IndexedMessage, b: IndexedMessage) => b.createdAt - a.createdAt || b.id - a.id;
  await scan((m) => {
    if (!matches(m, q, ctx)) return;
    out.push(m);
    // Keep memory bounded on huge result sets: trim to the newest `limit` now and then.
    if (out.length >= limit * 4) out = out.sort(byNewest).slice(0, limit);
  });
  return out.sort(byNewest).slice(0, limit);
}

export interface Segment {
  text: string;
  hit: boolean;
}

/** A short excerpt around the first match, split so the UI can wrap hits as text nodes (no HTML). */
export function snippet(text: string, terms: string[], radius = 60): Segment[] {
  const flat = text.replace(/\s+/g, " ").trim();
  const lower = flat.toLowerCase();
  const found = terms.filter(Boolean).flatMap((t) => {
    const i = lower.indexOf(t);
    return i < 0 ? [] : [i];
  });
  const first = found.length ? Math.min(...found) : 0;
  const start = Math.max(0, first - radius);
  const end = Math.min(flat.length, first + radius * 2);
  const slice = flat.slice(start, end);
  const sl = slice.toLowerCase();
  const marks: [number, number][] = [];
  for (const t of terms) {
    if (!t) continue;
    for (let i = sl.indexOf(t); i >= 0; i = sl.indexOf(t, i + t.length)) marks.push([i, i + t.length]);
  }
  marks.sort((a, b) => a[0] - b[0]);
  const segs: Segment[] = [];
  let at = 0;
  for (const [s, e] of marks) {
    if (s < at) continue;
    if (s > at) segs.push({ text: slice.slice(at, s), hit: false });
    segs.push({ text: slice.slice(s, e), hit: true });
    at = e;
  }
  if (at < slice.length) segs.push({ text: slice.slice(at), hit: false });
  if (start > 0) segs.unshift({ text: "…", hit: false });
  if (end < flat.length) segs.push({ text: "…", hit: false });
  return segs;
}
