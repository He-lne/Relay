/**
 * A small, safe markdown subset for server messages. Produces a typed tree; the renderer builds React elements from it,
 * so no HTML string is ever created. Links are http(s) only. Mentions are tokens in the plaintext:
 * <@userId>, <@&roleId>, <#channelId> and @everyone.
 */
export type Inline =
  | { t: "text"; v: string }
  | { t: "bold" | "italic" | "strike" | "spoiler"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "link"; href: string; c: Inline[] }
  | { t: "user" | "role" | "channel"; id: string }
  | { t: "everyone" };

export type Block =
  | { t: "p"; c: Inline[] }
  | { t: "quote"; c: Inline[] }
  | { t: "code"; lang: string; v: string }
  | { t: "list"; ordered: boolean; items: Inline[][] };

const MAX_DEPTH = 4;
const ID = "[0-9a-f-]{36}";
const URL_RE = /^https?:\/\/[^\s<>"'`]{1,2000}/;
const TOKEN_RE = new RegExp(`^<(@&|@|#)(${ID})>`);

/** Only http(s) with a real host; no credentials. */
export function safeHref(raw: string): string | null {
  try {
    const u = new URL(raw);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname || u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

const PAIRS: { mark: string; t: "bold" | "italic" | "strike" | "spoiler" }[] = [
  { mark: "**", t: "bold" },
  { mark: "||", t: "spoiler" },
  { mark: "~~", t: "strike" },
  { mark: "*", t: "italic" },
  { mark: "_", t: "italic" },
];

export function parseInline(src: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ t: "text", v: buf });
    buf = "";
  };
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    if (rest[0] === "\\" && rest.length > 1) {
      buf += rest[1];
      i += 2;
      continue;
    }
    if (rest[0] === "`") {
      const end = rest.indexOf("`", 1);
      if (end > 1) {
        flush();
        out.push({ t: "code", v: rest.slice(1, end) });
        i += end + 1;
        continue;
      }
    }
    const tok = rest.match(TOKEN_RE);
    if (tok) {
      flush();
      out.push({ t: tok[1] === "@" ? "user" : tok[1] === "@&" ? "role" : "channel", id: tok[2] });
      i += tok[0].length;
      continue;
    }
    if (rest.startsWith("@everyone") && !/\w/.test(src[i - 1] ?? "")) {
      flush();
      out.push({ t: "everyone" });
      i += 9;
      continue;
    }
    const url = rest.match(URL_RE);
    if (url && !/\w/.test(src[i - 1] ?? "")) {
      const trimmed = url[0].replace(/[.,;:!?)\]]+$/, "");
      const href = safeHref(trimmed);
      if (href) {
        flush();
        out.push({ t: "link", href, c: [{ t: "text", v: trimmed }] });
        i += trimmed.length;
        continue;
      }
    }
    let matched = false;
    if (depth < MAX_DEPTH) {
      for (const { mark, t } of PAIRS) {
        if (!rest.startsWith(mark)) continue;
        const end = rest.indexOf(mark, mark.length);
        if (end > mark.length && !/^\s/.test(rest[mark.length])) {
          flush();
          out.push({ t, c: parseInline(rest.slice(mark.length, end), depth + 1) });
          i += end + mark.length;
          matched = true;
          break;
        }
      }
    }
    if (matched) continue;
    buf += rest[0];
    i++;
  }
  flush();
  return out;
}

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ t: "p", c: parseInline(para.join("\n")) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^```([\w+-]{0,20})\s*$/);
    if (fence) {
      flushPara();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      blocks.push({ t: "code", lang: fence[1], v: body.join("\n") });
      continue;
    }
    if (/^>\s?/.test(line)) {
      flushPara();
      const q: string[] = [line.replace(/^>\s?/, "")];
      while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1])) q.push(lines[++i].replace(/^>\s?/, ""));
      blocks.push({ t: "quote", c: parseInline(q.join("\n")) });
      continue;
    }
    const li = line.match(/^(?:([-*])|(\d{1,3})\.)\s+(.*)$/);
    if (li) {
      flushPara();
      const ordered = !li[1];
      const items: Inline[][] = [parseInline(li[3])];
      while (i + 1 < lines.length) {
        const n = lines[i + 1].match(/^(?:([-*])|(\d{1,3})\.)\s+(.*)$/);
        if (!n || !n[1] !== ordered) break;
        items.push(parseInline(n[3]));
        i++;
        if (items.length >= 50) break;
      }
      blocks.push({ t: "list", ordered, items });
      continue;
    }
    if (line.trim() === "") flushPara();
    else para.push(line);
  }
  flushPara();
  return blocks;
}

/** Ids mentioned in a message, for the metadata sent beside the ciphertext. */
export function extractMentions(src: string): { users: string[]; roles: string[]; everyone: boolean } {
  const users = new Set<string>();
  const roles = new Set<string>();
  let everyone = false;
  const walk = (inl: Inline[]) => {
    for (const x of inl) {
      if (x.t === "user") users.add(x.id);
      else if (x.t === "role") roles.add(x.id);
      else if (x.t === "everyone") everyone = true;
      else if ("c" in x) walk(x.c);
    }
  };
  for (const b of parseMarkdown(src)) {
    if (b.t === "p" || b.t === "quote") walk(b.c);
    else if (b.t === "list") b.items.forEach(walk);
  }
  return { users: [...users].slice(0, 10), roles: [...roles].slice(0, 5), everyone };
}
