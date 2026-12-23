import { describe, expect, it } from "vitest";
import {
  cleanLook,
  decodeShareCode,
  encodeShareCode,
  EMPTY_LOOK,
  LOOK_MAX,
  parseLook,
  serializeLook,
} from "../profileLook";

describe("profile look: only allowlisted values survive", () => {
  it("round-trips a full look", () => {
    const look = {
      ...EMPTY_LOOK,
      font: "serif",
      color: { kind: "gradient", colors: ["#ff0000", "#0000ff"] },
      fx: "glow",
      frame: "neon",
      shape: "squircle",
      layout: "centered",
      card: "#112233",
      links: [{ label: "Site", url: "https://example.com/me" }],
    } as const;
    const raw = serializeLook(look as never);
    expect(raw.length).toBeLessThanOrEqual(LOOK_MAX);
    expect(parseLook(raw)).toEqual(look);
  });
  it("drops unknown values and keys instead of storing them", () => {
    const l = cleanLook({ font: "comic", fx: "url(x)", frame: "ring", shape: 5, evil: "<script>", card: "red; x" });
    expect(l.font).toBe("sans");
    expect(l.fx).toBe("none");
    expect(l.frame).toBe("ring");
    expect(l.shape).toBe("circle");
    expect(l.card).toBeNull();
    expect(JSON.stringify(l)).not.toContain("script");
  });
  it("accepts only https links without credentials, at most 4", () => {
    const l = cleanLook({
      links: [
        { label: "ok", url: "https://example.com" },
        { label: "js", url: "javascript:alert(1)" },
        { label: "http", url: "http://example.com" },
        { label: "cred", url: "https://a:b@example.com" },
        { label: "nodot", url: "https://localhost" },
        { label: "a", url: "https://a.example" },
        { label: "b", url: "https://b.example" },
        { label: "c", url: "https://c.example" },
        { label: "d", url: "https://d.example" },
      ],
    });
    expect(l.links.map((x) => x.label)).toEqual(["ok", "a", "b", "c"]);
  });
  it("cleanLook is idempotent on an already-parsed look (gradient colours survive)", () => {
    const once = cleanLook({
      color: "g:#ff0000:#0000ff",
      frame: "gold",
      links: [{ label: "a", url: "https://a.example" }],
    });
    expect(once.color).toEqual({ kind: "gradient", colors: ["#ff0000", "#0000ff"] });
    expect(cleanLook(once)).toEqual(once);
    expect(cleanLook({ color: { kind: "solid", color: "url(x)" } }).color).toEqual({ kind: "none" });
  });
  it("a malformed colour object is dropped, never a crash (the Worker must answer 400/200, not 500)", () => {
    expect(cleanLook({ color: { kind: "gradient" } }).color).toEqual({ kind: "none" });
    expect(cleanLook({ color: { kind: "gradient", colors: null } }).color).toEqual({ kind: "none" });
    expect(cleanLook({ color: { kind: "solid", color: 5 } }).color).toEqual({ kind: "none" });
  });
  it("a link label of only invisible characters is refused", () => {
    expect(cleanLook({ links: [{ label: "\u2060\ufeff", url: "https://a.example" }] }).links).toEqual([]);
  });
  it("parseLook of garbage or oversized input is the empty look", () => {
    expect(parseLook("not json")).toEqual(EMPTY_LOOK);
    expect(parseLook(null)).toEqual(EMPTY_LOOK);
    expect(parseLook("x".repeat(LOOK_MAX + 1))).toEqual(EMPTY_LOOK);
  });
});

describe("share code", () => {
  it("round-trips banner, accent and look but never links", () => {
    const look = cleanLook({ font: "mono", frame: "gold", links: [{ label: "me", url: "https://example.com" }] });
    const code = encodeShareCode({ banner: "live:aurora:pulse", accent: "#abcdef", look });
    expect(code.startsWith("RLK1-")).toBe(true);
    const back = decodeShareCode(code);
    expect(back?.banner).toBe("live:aurora:pulse");
    expect(back?.accent).toBe("#abcdef");
    expect(back?.look.font).toBe("mono");
    expect(back?.look.links).toEqual([]);
  });
  it("rejects tampered or foreign codes", () => {
    expect(decodeShareCode("RLK1-%%%")).toBeNull();
    expect(decodeShareCode("hello")).toBeNull();
    expect(decodeShareCode("RLK2-abc")).toBeNull();
  });
  it("sanitises a code that carries disallowed banner or accent values", () => {
    const evil = btoa(JSON.stringify({ b: "url(javascript:x)", a: "red", l: { font: "mono" } }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const back = decodeShareCode(`RLK1-${evil}`);
    expect(back?.banner).toBeNull();
    expect(back?.accent).toBeNull();
    expect(back?.look.font).toBe("mono");
  });
});
