import { describe, expect, it } from "vitest";
import { blobBytes, checkBlobLimits, MAX_BLOB_BYTES, MAX_PER_SCOPE_IDS } from "../settings";
import { cleanHex, cleanLine, cleanMultiline, cleanStatus, foldName, graphemeCount, isSingleEmoji } from "../profile";

describe("text sanitising", () => {
  it("strips control, zero-width and bidi characters", () => {
    expect(cleanLine("a\u0000b\u200Bc\u202Ed\u2066e\u2069f\uFEFFg\u00ADh")).toBe("abcdefgh");
    expect(cleanLine("  many \n\t spaces  ")).toBe("many spaces");
    expect(cleanLine("\u202E\u202D")).toBe("");
  });
  it("normalises to NFC", () => {
    expect(cleanLine("e\u0301")).toBe("\u00e9");
  });
  it("keeps the joiner for status text, not for names", () => {
    const family = "👨‍👩‍👧";
    expect(cleanStatus(`hi ${family}`)).toBe(`hi ${family}`);
    expect(cleanLine(family)).not.toContain("\u200D");
  });
  it("keeps newlines in a bio but limits blank lines", () => {
    expect(cleanMultiline("a\r\n\r\n\r\n\r\nb\u202E")).toBe("a\n\nb");
  });
});

describe("emoji and colours", () => {
  it.each(["🙂", "👨‍👩‍👧", "🇫🇷", "👍🏽", "1️⃣", "❤️"])("accepts %s", (e) => expect(isSingleEmoji(e)).toBe(true));
  it.each(["", "ab", "🙂🙂", "a", "🙂\u202E", "👨‍👩‍👧‍👦‍👨‍👩‍👧‍👦‍👨‍👩‍👧‍👦", " 🙂"])("rejects %j", (e) =>
    expect(isSingleEmoji(e)).toBe(false),
  );
  it("counts graphemes", () => expect(graphemeCount("👨‍👩‍👧a")).toBe(2));
  it("hex colours are anchored", () => {
    expect(cleanHex("#AbC")).toBe("#abc");
    expect(cleanHex("#aabbcc")).toBe("#aabbcc");
    for (const bad of ["red", "#abcd", "#aabbccdd", "#abc;", "#abc\n", "url(x)", "# abc", "", "#ggg"])
      expect(cleanHex(bad), bad).toBeNull();
  });
});

describe("impersonation folding", () => {
  it("folds case, width, accents, separators and look-alikes", () => {
    const base = foldName("admin");
    for (const v of ["ADMIN", "Ａｄｍｉｎ", "ádmin", "a.d.m.i.n", "a d_m-in", "аdmin", "adm\u200Bin", "admіn"]) {
      expect(foldName(v), v).toBe(base);
    }
    expect(foldName("bob")).not.toBe(foldName("rob"));
  });
});

describe("settings blob limits", () => {
  it("exports the caps", () => {
    expect(MAX_BLOB_BYTES).toBe(16384);
    expect(MAX_PER_SCOPE_IDS).toBe(64);
  });
  it("checks bytes, in UTF-8", () => {
    expect(checkBlobLimits("x".repeat(MAX_BLOB_BYTES))).toEqual({ ok: true });
    expect(checkBlobLimits("x".repeat(MAX_BLOB_BYTES + 1))).toEqual({ ok: false, problem: "bytes" });
    expect(blobBytes("é")).toBe(2);
    expect(checkBlobLimits("é".repeat(MAX_BLOB_BYTES / 2 + 1))).toEqual({ ok: false, problem: "bytes" });
  });
  it("checks id counts on readable blobs only", () => {
    const ids = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${i}`.padStart(8, "a"), {}]));
    const doc = (n: number, k = "userServer") =>
      JSON.stringify({ v: 1, user: {}, userServer: {}, userChannel: {}, [k]: ids(n) });
    expect(checkBlobLimits(doc(MAX_PER_SCOPE_IDS))).toEqual({ ok: true });
    expect(checkBlobLimits(doc(MAX_PER_SCOPE_IDS + 1))).toEqual({ ok: false, problem: "ids" });
    expect(checkBlobLimits(doc(MAX_PER_SCOPE_IDS + 1, "userChannel"))).toEqual({ ok: false, problem: "ids" });
    expect(checkBlobLimits("sealed-opaque-text")).toEqual({ ok: true });
    expect(checkBlobLimits("{broken")).toEqual({ ok: true });
  });
});
