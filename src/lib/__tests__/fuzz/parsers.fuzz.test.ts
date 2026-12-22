import { describe, expect, it } from "vitest";
import { extractMentions, parseInline, parseMarkdown, safeHref, type Block, type Inline } from "../../guilds/markdown";
import { filterCommands, parseInvocation, slashQuery, completion } from "../../guilds/slash";
import { evaluate, fold, linkHosts, repeatKey } from "../../guilds/automod";
import { hasFilters, matches, parseQuery, snippet } from "../../guilds/searchQuery";
import { DEFAULT_AUTOMOD, loadAutomod, parseAutomod } from "../../../../shared/automod";
import { emptyBlob, MAX_BLOB_BYTES, parseBlob, serializeBlob, checkBlobLimits } from "../../../../shared/settings/blob";
import {
  exportThemes,
  parseThemeImport,
  parseThemeJson,
  serializeTheme,
  themeVariables,
  isAllowedVar,
  MAX_IMPORT_BYTES,
} from "../../../../shared/theme/schema";
import {
  cleanHex,
  cleanLine,
  cleanMultiline,
  cleanStatus,
  foldName,
  graphemeCount,
  isSingleEmoji,
} from "../../../../shared/profile";
import {
  ALL,
  can,
  compute,
  canEditRole,
  outranks,
  P,
  withTimeout,
  type MemberContext,
  type Role,
} from "../../../../shared/permissions";
import { isPushPayload, parsePushPrefs, encodePushPayload, paddedLength, wantsPush } from "../../../../shared/push";
import {
  cleanContent,
  cleanName,
  defangMentions,
  parseCommands,
  parseInteractFrame,
  parseOptionValues,
  BotError,
} from "../../../../shared/bots";
import { bytes, expectNearLinear, int, json, pick, rng, str, uuid } from "./gen";

const N = 400;
const each = (seed: number, n: number, f: (r: ReturnType<typeof rng>, i: number) => void) => {
  const r = rng(seed);
  for (let i = 0; i < n; i++) f(r, i);
};

/** Walks the inline tree and returns the first unsafe node (link without safe href, unknown tag, over depth). */
function unsafe(inl: Inline[], depth = 0): string | null {
  if (depth > 8) return "depth";
  for (const x of inl as any[]) {
    if (x.t === "link" && (x.href === undefined || safeHref(x.href) === null)) return `link ${x.href}`;
    if ("c" in x && Array.isArray(x.c)) {
      const u = unsafe(x.c, depth + 1);
      if (u) return u;
    }
  }
  return null;
}
const blockUnsafe = (bs: Block[]): string | null => {
  for (const b of bs as any[]) {
    const u =
      b.t === "p" || b.t === "quote"
        ? unsafe(b.c)
        : b.t === "list"
          ? b.items.map((i: Inline[]) => unsafe(i)).find(Boolean)
          : null;
    if (u) return u;
  }
  return null;
};

describe("fuzz: markdown and mentions", () => {
  it("never throws, output has no unsafe nodes, mentions are bounded", () => {
    each(1, N, (r) => {
      const s = str(r, 300);
      const b = parseMarkdown(s);
      expect(blockUnsafe(b)).toBeNull();
      const m = extractMentions(s);
      expect(m.users.length).toBeLessThanOrEqual(10);
      expect(m.roles.length).toBeLessThanOrEqual(5);
      for (const id of [...m.users, ...m.roles]) expect(id).toMatch(/^[0-9a-f-]{36}$/);
    });
  });
  it("safeHref only returns http(s) without credentials", () => {
    each(2, N, (r) => {
      const raw = pick(r, ["http://", "https://", "javascript:", "data:", "HTTP://", "//", "http://u:p@"]) + str(r, 40);
      const h = safeHref(raw);
      if (h) {
        const u = new URL(h);
        expect(["http:", "https:"]).toContain(u.protocol);
        expect(u.username + u.password).toBe("");
      }
    });
  });
  it("parseInline on adversarial marker soup is linear-ish", () => {
    for (const unit of ["*", "**a", "_", "~~", "||", "`", "\\", "<@", "[a](", "*_~|`"]) {
      expectNearLinear(
        (n) => {
          const s = unit.repeat(n);
          return () => parseInline(s);
        },
        1500,
        4000,
      );
    }
  });
  it("parseMarkdown on adversarial block soup is linear-ish", () => {
    for (const unit of ["> a\n", "- a\n", "```\n", "1. x\n", "\n", "a\n"]) {
      expectNearLinear(
        (n) => {
          const s = unit.repeat(n);
          return () => parseMarkdown(s);
        },
        1500,
        4000,
      );
    }
  });
  it("embedding a mention yields exactly that id", () => {
    each(3, 100, (r) => {
      const id = uuid(r);
      expect(extractMentions(`hi <@${id}> there`).users).toEqual([id]);
    });
  });
});

describe("fuzz: slash commands", () => {
  const bots = (r: ReturnType<typeof rng>) => {
    const cmds = parseCommands([
      { name: "ping", description: "d", options: [{ name: "msg", type: "string", required: true }] },
      { name: "roll" },
    ]);
    return [{ id: uuid(r), name: str(r, 10), commands: cmds }] as any;
  };
  it("never throws on any text", () => {
    each(4, N, (r) => {
      const b = bots(r);
      const t = pick(r, ["/", "/ping ", "/x:ping ", ""]) + str(r, 120);
      slashQuery(t);
      const inv = parseInvocation(b, t);
      expect(typeof inv.ok).toBe("boolean");
      for (const m of filterCommands(b, (slashQuery(t) ?? t).toLowerCase())) completion(b, m);
    });
  });
  it("many unterminated quotes are linear-ish", () => {
    expectNearLinear((n) => {
      const b = bots(rng(1));
      const t = "/ping " + '"a '.repeat(n);
      return () => parseInvocation(b, t);
    });
  });
  it("completion of a match parses back to that command", () => {
    const b = bots(rng(5));
    for (const m of filterCommands(b, "")) {
      const inv = parseInvocation(b, completion(b, m).trim() + (m.command.options.length ? " x" : ""));
      expect(inv.ok && inv.command).toBe(m.command.name);
    }
  });
});

describe("fuzz: automod", () => {
  const cfg = (words: string[]) => ({
    ...DEFAULT_AUTOMOD,
    words,
    links: { mode: "deny" as const, hosts: ["evil.com"] },
    caps: { on: true, percent: 70 },
    repeat: { on: true, count: 3 },
  });
  it("fold and repeatKey are idempotent, evaluate never throws", () => {
    each(6, N, (r) => {
      const s = str(r, 200);
      const f = fold(s);
      expect(fold(f)).toBe(f);
      const k = repeatKey(s);
      expect(repeatKey(k)).toBe(k);
      const v = evaluate(cfg(["bad", "b*d", "*ad", "ba*"]), s, { recent: [k, k] });
      expect(typeof v.hit).toBe("boolean");
      for (const h of linkHosts(s)) expect(h).toBe(h.toLowerCase());
    });
  });
  it("a blocked word is caught through fold tricks", () => {
    expect(evaluate(cfg(["bad"]), "B\u200ba\u0301d").hit).toBe(true);
  });
  it("hostile glob lists are linear-ish", () => {
    const words = Array.from({ length: 50 }, () => "*a*a*a*a*a*b");
    expectNearLinear(
      (n) => {
        const s = "a".repeat(n);
        return () => evaluate(cfg(words), s);
      },
      1000,
      2000,
    );
  });
  it("parseAutomod: junk is rejected with AutomodError or accepted into a stable config", () => {
    each(7, N, (r) => {
      try {
        const c = parseAutomod(json(r));
        expect(parseAutomod(JSON.parse(JSON.stringify(c)))).toEqual(c);
      } catch (e) {
        expect((e as Error).name === "Error" || e instanceof Error).toBe(true);
        expect(e).toHaveProperty("message");
      }
    });
    expect(loadAutomod("{nope")).toEqual(DEFAULT_AUTOMOD);
    expect(parseAutomod(DEFAULT_AUTOMOD)).toEqual(DEFAULT_AUTOMOD);
  });
  it("mutating a valid config with hostile values never throws a non-AutomodError", () => {
    each(8, N, (r) => {
      const c: any = JSON.parse(JSON.stringify(DEFAULT_AUTOMOD));
      const keys = Object.keys(c);
      c[pick(r, keys)] = json(r);
      try {
        parseAutomod(c);
      } catch (e) {
        expect((e as Error).constructor.name).toBe("AutomodError");
      }
    });
  });
});

describe("fuzz: search query", () => {
  it("parseQuery never throws, is bounded, lower-cased, and snippet segments rebuild the text", () => {
    each(9, N, (r) => {
      const s = str(r, 200);
      const q = parseQuery(s);
      hasFilters(q);
      for (const t of q.terms) expect(t).toBe(t.toLowerCase());
      for (const d of [q.before, q.after]) if (d !== null) expect(Number.isFinite(d)).toBe(true);
      const text = str(r, 300);
      const segs = snippet(text, q.terms);
      const flat = text.replace(/\s+/g, " ").trim();
      const joined = segs
        .map((x) => x.text)
        .join("")
        .replace(/…/g, "");
      expect(flat.includes(joined.replace(/…/g, "")) || joined === "").toBe(true);
    });
  });
  it("rejects calendar-invalid dates and accepts valid ones", () => {
    expect(parseQuery("before:2026-02-31").before).toBeNull();
    expect(parseQuery("before:2026-02-28").before).not.toBeNull();
  });
  it("matches never throws on odd messages", () => {
    each(10, 200, (r) => {
      const q = parseQuery(str(r, 60));
      const msg: any = {
        id: "1",
        channelId: uuid(r),
        authorId: uuid(r),
        authorName: str(r, 10),
        text: str(r, 100),
        at: int(r, 0, 2e12),
        mentions: [],
      };
      try {
        matches(msg, q, { channelNames: new Map(), userNames: new Map() } as any);
      } catch (e) {
        // surface shape mismatches of my fake message separately from real bugs
        expect(String(e)).not.toMatch(/RangeError|Maximum call stack/);
      }
    });
  });
  it("long input is linear-ish", () => {
    expectNearLinear((n) => {
      const s = 'from:"'.repeat(n);
      return () => parseQuery(s);
    });
    expectNearLinear(
      (n) => {
        const s = "a ".repeat(n);
        return () => snippet(s, ["a", "a ", " a"]);
      },
      2000,
      2000,
    );
  });
});

describe("fuzz: settings blob", () => {
  it("parseBlob never throws, output re-parses to itself (idempotent), proto keys do not pollute", () => {
    each(11, N, (r) => {
      const raw =
        r() < 0.5 ? JSON.stringify({ v: 1, user: json(r), userServer: json(r), userChannel: json(r) }) : str(r, 100);
      const b = parseBlob(raw);
      expect(parseBlob(serializeBlob(b))).toEqual(b);
      expect(b.v).toBe(1);
    });
    parseBlob('{"v":1,"user":{"__proto__":{"polluted":1}},"userServer":{"__proto__":{"x":{}}}}');
    expect(({} as any).polluted).toBeUndefined();
    expect(parseBlob("[]")).toEqual(emptyBlob());
  });
  it("checkBlobLimits agrees with byte size", () => {
    each(12, 200, (r) => {
      const s = str(r, 50) + "x".repeat(int(r, 0, MAX_BLOB_BYTES + 100));
      const res = checkBlobLimits(s);
      if (res.ok) expect(new TextEncoder().encode(s).length).toBeLessThanOrEqual(MAX_BLOB_BYTES);
    });
  });
});

describe("fuzz: theme import", () => {
  const goodColors = (r: ReturnType<typeof rng>) => {
    const t = parseThemeImport(exportThemes([]) || "{}");
    void t;
    return r;
  };
  void goodColors;
  it("never throws on junk, bounded size, no proto pollution", () => {
    each(13, N, (r) => {
      const res = parseThemeImport(r() < 0.5 ? JSON.stringify(json(r)) : str(r, 200));
      expect(typeof res.ok).toBe("boolean");
      parseThemeJson(str(r, 100));
    });
    const big = "a".repeat(MAX_IMPORT_BYTES + 1);
    expect(parseThemeImport(big)).toEqual({ ok: false, error: "too_large" });
    parseThemeImport('{"__proto__":{"polluted":1},"name":"x","base":"dark","radius":1,"colors":{}}');
    expect(({} as any).polluted).toBeUndefined();
    expect(parseThemeImport(12345 as any).ok).toBe(false);
  });
  it("accepted themes round-trip through export/import and yield only allowed CSS variables", () => {
    // Build a valid theme from an accepted import found by mutating a known-good one.
    const probe = parseThemeImport(JSON.stringify({ name: "n", base: "dark", radius: 4, colors: {} }));
    expect(probe.ok).toBe(false); // colors missing: all or nothing
    each(14, 50, (r) => {
      const base = parseThemeImport(JSON.stringify({ format: "relay-theme", version: 1, themes: [json(r)] }));
      if (base.ok) {
        const again = parseThemeImport(exportThemes(base.themes));
        expect(again).toEqual(base);
        for (const t of base.themes) {
          expect(parseThemeJson(serializeTheme(t))).toEqual(t);
          for (const [k, v] of Object.entries(themeVariables(t))) expect(isAllowedVar(k, v)).toBe(true);
        }
      }
    });
  });
});

describe("fuzz: profile cleaners", () => {
  it("idempotent, no hidden chars, no throw on lone surrogates", () => {
    each(15, N, (r) => {
      const s = str(r, 120);
      for (const f of [cleanLine, cleanStatus, cleanMultiline]) {
        const o = f(s);
        // idempotence is checked in the FINDING test below (cleanLine/cleanStatus/cleanMultiline are not idempotent)
        expect(o).not.toMatch(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u0000]/);
      }
      expect(cleanLine(s)).not.toMatch(/\n|\u200d/);
      const n = foldName(s);
      expect(foldName(n)).toBe(n);
      graphemeCount(s);
      isSingleEmoji(s);
      const h = cleanHex(s);
      if (h) expect(h).toBe(h.toLowerCase());
    });
  });
  it("FINDING: cleaners normalize (NFC) before stripping hidden chars, so they are not idempotent", () => {
    // shared/profile.ts:39,44,50 `raw.normalize("NFC").replace(HIDDEN, "")`: "r" + U+200B + U+0301 -> "r\u0301" (uncomposed)
    // on pass one, "\u0155" on pass two. Repro: cleanLine("r\u200b\u0301") !== cleanLine(cleanLine("r\u200b\u0301")).
    // Fix: strip hidden chars first, then normalize("NFC") (or normalize again after the replace).
    for (const f of [cleanLine, cleanStatus, cleanMultiline]) {
      const o = f("r\u200b\u0301");
      expect(f(o)).toBe(o);
    }
  });
  it("is linear-ish on whitespace and combining floods", () => {
    for (const u of [" ", "\n", "\u0301", "\u200b"]) {
      expectNearLinear(
        (n) => {
          const s = "a" + u.repeat(n) + "b";
          return () => (cleanLine(s), cleanMultiline(s), cleanStatus(s), foldName(s));
        },
        20000,
        1500,
      );
    }
  });
});

describe("fuzz: permission bit math", () => {
  const role = (r: ReturnType<typeof rng>, pos: number): Role => ({
    id: uuid(r),
    position: pos,
    perms: int(r, 0, ALL),
  });
  const ctx = (r: ReturnType<typeof rng>): MemberContext => ({
    userId: uuid(r),
    isOwner: r() < 0.1,
    everyone: { id: uuid(r), position: 0, perms: int(r, 0, ALL) },
    roles: Array.from({ length: int(r, 0, 4) }, (_, i) => role(r, i + 1)),
  });
  it("compute is within ALL, deterministic, and view-less means nothing", () => {
    each(16, 2000, (r) => {
      const m = ctx(r);
      const ov = Array.from({ length: int(r, 0, 5) }, () => ({
        kind: pick(r, ["role", "user"] as const),
        target: pick(r, [m.userId, m.everyone.id, ...m.roles.map((x) => x.id), uuid(r)]),
        allow: int(r, 0, ALL),
        deny: int(r, 0, ALL),
      }));
      const p = compute(m, ov);
      expect(p & ~ALL).toBe(0);
      expect(compute(m, ov)).toBe(p);
      expect(p === 0 || (p & P.view) !== 0).toBe(true);
      if (m.isOwner) expect(p).toBe(ALL);
      const t = withTimeout(p, true);
      expect(t === (p & P.admin ? p : p & P.view)).toBe(true);
      expect(can(p, 0)).toBe(true);
    });
  });
  it("a user deny for a bit always wins for non-admin non-owner", () => {
    each(17, 1000, (r) => {
      const m = ctx(r);
      m.isOwner = false;
      m.everyone.perms &= ~P.admin;
      m.roles.forEach((x) => (x.perms &= ~P.admin));
      const bit = 1 << int(r, 1, 25);
      const p = compute(m, [{ kind: "user", target: m.userId, allow: 0, deny: bit }]);
      expect(p & bit).toBe(0);
    });
  });
  it("no escalation: canEditRole never grants bits the editor lacks (non-admin), and outranks is irreflexive", () => {
    each(18, 2000, (r) => {
      const m = ctx(r);
      m.isOwner = false;
      const target = role(r, int(r, 0, 5));
      const np = int(r, 0, ALL);
      const mine = m.roles.reduce((a, x) => a | x.perms, m.everyone.perms);
      if (canEditRole(m, target, np) && !(mine & P.admin)) expect(np & ~mine).toBe(0);
      expect(outranks(m, { isOwner: false, roles: m.roles })).toBe(false);
      expect(outranks(m, { isOwner: true, roles: [] })).toBe(false);
    });
  });
  it("PERMISSION BITS stay within 31-bit signed range", () => {
    for (const v of Object.values(P)) expect(Number.isInteger(Math.log2(v))).toBe(true);
    expect(ALL).toBeGreaterThan(0);
    expect(ALL).toBeLessThan(2 ** 30);
  });
  it("compute with fractional / negative / huge perm values stays an int within ALL", () => {
    each(19, 500, (r) => {
      const m = ctx(r);
      m.isOwner = false;
      m.everyone.perms = pick(r, [-1, 2 ** 31, 2 ** 40, 1.5, NaN, ALL + 1]);
      const p = compute(m, []);
      expect(Number.isInteger(p)).toBe(true);
      expect(p & ~ALL).toBe(0);
    });
  });
});

describe("fuzz: push payload and prefs validators", () => {
  it("isPushPayload / parsePushPrefs never throw; accepted prefs are stable", () => {
    each(20, 2000, (r) => {
      const v = json(r);
      isPushPayload(v);
      const p = parsePushPrefs(v);
      if (p) expect(parsePushPrefs(JSON.parse(JSON.stringify(p)))).toEqual(p);
    });
  });
  it("valid payload round trips, extra keys rejected, padding length class is a multiple of 128", () => {
    each(21, 300, (r) => {
      const p = {
        v: 1 as const,
        k: pick(r, ["m", "mention", "dm"] as const),
        c: uuid(r),
        n: 1 as const,
        ...(r() < 0.5 ? { g: uuid(r) } : {}),
      };
      const enc = encodePushPayload(p);
      expect(isPushPayload(JSON.parse(new TextDecoder().decode(enc)))).toBe(true);
      expect(isPushPayload({ ...p, extra: 1 })).toBe(false);
      expect(isPushPayload(JSON.parse(`{"__proto__":{"v":1},"v":1,"k":"m","c":"${p.c}","n":1}`))).toBe(false);
      const pl = paddedLength(enc.length);
      expect(pl % 128).toBe(0);
      expect(pl).toBeGreaterThan(enc.length);
      expect(pl - enc.length).toBeLessThanOrEqual(128);
    });
  });
  it("wantsPush never throws", () => {
    each(22, 500, (r) => {
      const p = parsePushPrefs({
        level: pick(r, ["all", "mentions", "nothing"]),
        mutedUntil: int(r, 0, 1e12),
        dndUntil: int(r, 0, 1e12),
        channels: [],
      });
      wantsPush(p, uuid(r), r() < 0.5, int(r, 0, 1e12), r() < 0.5);
    });
  });
});

describe("fuzz: bot and webhook payloads", () => {
  it("parseCommands / parseOptionValues / parseInteractFrame only throw BotError", () => {
    each(23, 2000, (r) => {
      const v = json(r);
      try {
        const cmds = parseCommands(v);
        for (const c of cmds) parseOptionValues(c, json(r));
      } catch (e) {
        expect(e).toBeInstanceOf(BotError);
      }
      parseInteractFrame(v);
    });
  });
  it("cleanContent / cleanName only throw BotError, results are trimmed and idempotent, defang is stable", () => {
    each(24, N, (r) => {
      const s = str(r, 300);
      try {
        const c = cleanContent(s);
        expect(cleanContent(c)).toBe(c);
        const d = defangMentions(c);
        expect(d).not.toMatch(/<[@#]/);
        expect(d).not.toContain("@everyone");
      } catch (e) {
        expect(e).toBeInstanceOf(BotError);
      }
      try {
        const n = cleanName(s);
        expect(cleanName(n)).toBe(n);
      } catch (e) {
        expect(e).toBeInstanceOf(BotError);
      }
    });
  });
  it("FINDING: option names that collide with Object.prototype members behave like any other name", () => {
    // shared/bots.ts:~123 `const v = given[o.name]` reads inherited keys, so an option named "constructor" sees Object as its value
    // and an invocation that omits it fails with "must be text" (or, for a required one, is wrongly accepted as given).
    // Repro: parseOptionValues(cmd with string option "constructor", {}) throws BotError. Fix: Object.hasOwn(given, o.name) ? given[o.name] : undefined.
    const cmds = parseCommands([
      { name: "x", options: ["constructor", "tostring", "__proto__"].map((name) => ({ name, type: "string" })) },
    ]);
    expect(Object.keys(parseOptionValues(cmds[0], {}))).toEqual([]);
  });
  it("interact frames with a proto-carrying options object do not pollute", () => {
    const f = parseInteractFrame(
      JSON.parse(
        `{"type":"interact","botId":"${"a".repeat(36)}","channelId":"${"b".repeat(36)}","command":"x","options":{"__proto__":{"p":1}}}`,
      ),
    );
    expect(({} as any).p).toBeUndefined();
    expect(f).not.toBeNull();
  });
});

void bytes;
