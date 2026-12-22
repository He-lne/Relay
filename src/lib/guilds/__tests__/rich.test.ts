import { describe, expect, it } from "vitest";
import { decodeRich, encodeRich, richPreview, tallyPoll, type Rich } from "../rich";
import { PACKS, stickerById, stickerId } from "../stickers";
import ar from "../../../i18n/guilds/rich.ar";
import en from "../../../i18n/guilds/rich.en";
import fr from "../../../i18n/guilds/rich.fr";
import { toB64url } from "../../../../shared/crypto/bytes";

const U = "11111111-2222-3333-4444-555555555555";
const forge = (o: unknown) => `<rx:${toB64url(new TextEncoder().encode(JSON.stringify(o)))}>x`;

describe("rich messages", () => {
  const poll: Rich = { t: "poll", q: "Pizza?", o: ["yes", "no"], multi: false, end: null };
  it("round-trips every kind with its caption", () => {
    const all: Rich[] = [
      poll,
      { t: "sticker", id: "mood/lol" },
      { t: "file", k: "gif", u: U, e: 2, m: "image/gif", w: 200, h: 100, n: "cat.gif", once: true },
      { t: "once" },
    ];
    for (const r of all) expect(decodeRich(encodeRich(r, "hello <b>"))).toEqual({ rich: r, caption: "hello <b>" });
  });
  it("leaves ordinary text alone", () => {
    expect(decodeRich("just text")).toBeNull();
    expect(richPreview("just text")).toBe("just text");
  });
  it("rejects hostile payloads", () => {
    expect(decodeRich("<rx:!!!>")).toBeNull();
    expect(decodeRich(forge({ t: "poll", q: "x", o: ["a"], multi: false }))).toBeNull();
    expect(decodeRich(forge({ t: "poll", q: "x", o: Array(11).fill("a"), multi: false }))).toBeNull();
    expect(decodeRich(forge({ t: "poll", q: "x", o: ["a", 1], multi: false }))).toBeNull();
    expect(decodeRich(forge({ t: "file", k: "image", u: "../../x", e: 1, m: "image/png", w: 1, h: 1 }))).toBeNull();
    expect(decodeRich(forge({ t: "file", k: "image", u: U, e: 1, m: "image/svg+xml", w: 1, h: 1 }))).toBeNull();
    expect(decodeRich(forge({ t: "file", k: "image", u: U, e: 1, m: "image/png", w: 99999, h: 1 }))).toBeNull();
    expect(decodeRich(forge({ t: "sticker", id: "../etc" }))).toBeNull();
    expect(decodeRich(forge({ t: "nope" }))).toBeNull();
    expect(decodeRich(forge(null))).toBeNull();
    expect(decodeRich(forge("str"))).toBeNull();
  });
  it("gives short previews for notifications and search", () => {
    expect(richPreview(encodeRich(poll))).toBe("📊 Pizza?");
    expect(richPreview(encodeRich({ t: "sticker", id: "mood/lol" }))).toBe("Sticker");
    expect(richPreview(encodeRich({ t: "once" }, "secret words"))).toBe("View once secret words");
  });
});

describe("poll tally", () => {
  it("counts voters once, even across options, and finds my picks", () => {
    const t = tallyPoll({ "1️⃣": ["a", "b"], "2️⃣": ["b", "me"], "👍": ["z"] }, 2, "me");
    expect(t.counts).toEqual([2, 2]);
    expect(t.total).toBe(3);
    expect(t.mine).toEqual([1]);
  });
});

describe("stickers", () => {
  it("every built-in id is wire-valid, unique and resolvable", () => {
    const seen = new Set<string>();
    for (const p of PACKS)
      for (const st of p.stickers) {
        const id = stickerId(p, st);
        expect(seen.has(id)).toBe(false);
        seen.add(id);
        expect(stickerById(id)).toBe(st);
        expect(decodeRich(encodeRich({ t: "sticker", id }))).not.toBeNull();
      }
    expect(seen.size).toBeGreaterThanOrEqual(40);
    expect(stickerById("mood/none")).toBeUndefined();
  });
});

describe("rich strings", () => {
  const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [code, d] of Object.entries({ ar, fr })) {
    it(`${code} has the English keys and placeholders`, () => {
      expect(Object.keys(d).sort()).toEqual(Object.keys(en).sort());
      for (const k of Object.keys(en))
        expect(holes((d as Record<string, string>)[k]!), k).toEqual(holes((en as Record<string, string>)[k]!));
    });
  }
});
