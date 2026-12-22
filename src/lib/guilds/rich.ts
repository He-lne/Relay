/**
 * Rich server messages: polls, stickers, GIFs, images and view-once. They are ordinary end-to-end encrypted text:
 * the plaintext starts with `<rx:BASE64URL(JSON)>` and anything after it is the caption. The server only ever sees
 * ciphertext. Everything here is validated strictly, because the payload comes from another member.
 */
import { fromB64url, toB64url } from "../../../shared/crypto/bytes";

export const POLL_MAX_OPTIONS = 10;
export const POLL_NUMBER_EMOJI = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟"] as const;

export type Rich =
  | { t: "poll"; q: string; o: string[]; multi: boolean; end: number | null; once?: boolean }
  | { t: "sticker"; id: string; once?: boolean }
  | {
      t: "file";
      k: "gif" | "image" | "sticker";
      u: string;
      /** The channel-key epoch the file was sealed with (the message may be sent under a newer one). */
      e: number;
      m: string;
      w: number;
      h: number;
      n: string;
      once?: boolean;
    }
  | { t: "once" };

const MIMES = new Set(["image/gif", "image/png", "image/jpeg", "image/webp"]);
const UUID = /^[0-9a-f-]{36}$/;
const STICKER_ID = /^[a-z0-9-]{1,24}\/[a-z0-9-]{1,32}$/;
const PREFIX = "<rx:";
const enc = new TextEncoder();
const dec = new TextDecoder();

const str = (v: unknown, max: number) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);
const dim = (v: unknown) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 8192 ? (v as number) : null);

/** `<rx:...>` + caption. */
export function encodeRich(r: Rich, caption = ""): string {
  return `${PREFIX}${toB64url(enc.encode(JSON.stringify(r)))}>${caption}`;
}

/** The payload and the caption, or null when this is an ordinary message (or the payload is not valid). */
export function decodeRich(text: string): { rich: Rich; caption: string } | null {
  if (!text.startsWith(PREFIX)) return null;
  const end = text.indexOf(">", PREFIX.length);
  if (end < 0 || end > 12_000) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(dec.decode(fromB64url(text.slice(PREFIX.length, end))));
  } catch {
    return null;
  }
  const rich = clean(raw);
  return rich ? { rich, caption: text.slice(end + 1) } : null;
}

function clean(raw: unknown): Rich | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const once = r.once === true ? { once: true as const } : {};
  if (r.t === "once") return { t: "once" };
  if (r.t === "sticker") {
    const id = str(r.id, 60);
    return id && STICKER_ID.test(id) ? { t: "sticker", id, ...once } : null;
  }
  if (r.t === "file") {
    const k = r.k === "gif" || r.k === "image" || r.k === "sticker" ? r.k : null;
    const u = str(r.u, 36);
    const m = str(r.m, 24);
    const w = dim(r.w);
    const h = dim(r.h);
    const e = Number.isInteger(r.e) && (r.e as number) >= 1 && (r.e as number) <= 1_000_000 ? (r.e as number) : null;
    if (!k || !u || !UUID.test(u) || !e || !m || !MIMES.has(m) || !w || !h) return null;
    return { t: "file", k, u, e, m, w, h, n: str(r.n, 80) ?? "", ...once };
  }
  if (r.t === "poll") {
    const q = str(r.q, 200);
    if (!q || !Array.isArray(r.o) || r.o.length < 2 || r.o.length > POLL_MAX_OPTIONS) return null;
    const o = r.o.map((x) => str(x, 80));
    if (o.some((x) => x === null)) return null;
    const end = Number.isFinite(r.end) && (r.end as number) > 0 ? Math.floor(r.end as number) : null;
    return { t: "poll", q, o: o as string[], multi: r.multi === true, end, ...once };
  }
  return null;
}

/** Plain text for notifications, search and reply previews. */
export function richPreview(text: string): string {
  const d = decodeRich(text);
  if (!d) return text;
  const r = d.rich;
  const label =
    r.t === "poll"
      ? `📊 ${r.q}`
      : r.t === "sticker"
        ? "Sticker"
        : r.t === "file"
          ? r.k === "gif"
            ? "GIF"
            : r.k === "sticker"
              ? "Sticker"
              : "Photo"
          : "View once";
  return d.caption ? `${label} ${d.caption}` : label;
}

/** The reaction a poll option uses. */
export const pollEmoji = (index: number): string | null => POLL_NUMBER_EMOJI[index] ?? null;

export interface PollTally {
  counts: number[];
  total: number;
  /** My choices (indexes). */
  mine: number[];
}

/** Votes are reactions on the poll message: option i is the i-th number emoji. */
export function tallyPoll(reactions: Record<string, string[]>, optionCount: number, me: string): PollTally {
  const counts: number[] = [];
  const mine: number[] = [];
  const voters = new Set<string>();
  for (let i = 0; i < optionCount; i++) {
    const users = reactions[POLL_NUMBER_EMOJI[i]!] ?? [];
    counts.push(users.length);
    if (users.includes(me)) mine.push(i);
    for (const u of users) voters.add(u);
  }
  return { counts, total: voters.size, mine };
}
