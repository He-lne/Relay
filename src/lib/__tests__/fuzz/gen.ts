/** Seeded generators for the fuzz tests (no dependency). Same seed, same inputs, every run. */

export type Rng = () => number;

/** mulberry32 */
export function rng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const int = (r: Rng, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
export const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];

/** Characters that stress the parsers: markers, brackets, quotes, escapes, hidden/bidi/combining/astral. */
export const NASTY = [
  "*",
  "**",
  "_",
  "__",
  "~~",
  "||",
  "`",
  "```",
  "\\",
  "<",
  ">",
  "<@",
  "<@&",
  "<#",
  "@everyone",
  "@here",
  "[",
  "]",
  "(",
  ")",
  '"',
  "'",
  ":",
  "/",
  "http://",
  "https://",
  "www.",
  "\n",
  "\r\n",
  "\r",
  " ",
  "\t",
  "> ",
  "- ",
  "1. ",
  "\u200b",
  "\u202e",
  "\u0301",
  "é",
  "ا",
  "\u064b",
  "ـ",
  "😀",
  "👨‍👩‍👧",
  "\ud800",
  "\udc00",
  "\u0000",
  "İ",
  "ß",
  "ﬁ",
  "Ａ",
  "\uFEFF",
  "\u2028",
  "#",
  "@",
  "from:",
  "in:",
  "has:",
  "before:",
  "after:",
  "mentions:",
  "2026-02-31",
  "2026-01-01",
  "__proto__",
  "constructor",
];

export function str(r: Rng, maxLen = 80, alphabet: readonly string[] = NASTY): string {
  const n = int(r, 0, maxLen);
  let s = "";
  for (let i = 0; i < n; i++)
    s += r() < 0.7 ? pick(r, alphabet) : String.fromCharCode(int(r, 0x20, r() < 0.8 ? 0x7e : 0xffff));
  return s;
}

const ID_HEX = "0123456789abcdef";
export const uuid = (r: Rng): string => {
  let s = "";
  for (let i = 0; i < 36; i++) s += i === 8 || i === 13 || i === 18 || i === 23 ? "-" : ID_HEX[int(r, 0, 15)];
  return s;
};

/** Arbitrary JSON-ish value (including hostile keys) to throw at validators. */
export function json(r: Rng, depth = 0): unknown {
  const k = int(r, 0, depth > 3 ? 5 : 8);
  switch (k) {
    case 0:
      return null;
    case 1:
      return r() < 0.5;
    case 2:
      return pick(r, [0, -1, 1, 1.5, NaN, Infinity, -Infinity, 2 ** 53, -(2 ** 53), 1e308, 8.64e15, 8.64e15 + 1]);
    case 3:
      return str(r, 20);
    case 4:
      return int(r, -1000, 100000);
    case 5:
      return undefined;
    case 6:
      return Array.from({ length: int(r, 0, 6) }, () => json(r, depth + 1));
    default: {
      const o: Record<string, unknown> = {};
      const n = int(r, 0, 6);
      for (let i = 0; i < n; i++) {
        const key =
          r() < 0.2 ? pick(r, ["__proto__", "constructor", "prototype", "toString", "hasOwnProperty"]) : str(r, 8);
        Object.defineProperty(o, key, {
          value: json(r, depth + 1),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      return o;
    }
  }
}

export function bytes(r: Rng, n: number): Uint8Array {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = int(r, 0, 255);
  return b;
}

export function timed<T>(fn: () => T): { out: T; ms: number } {
  const t = performance.now();
  const out = fn();
  return { out, ms: performance.now() - t };
}

/** Throws if fn(4n) takes much more than a linear-ish multiple of fn(n) (loose: tolerates noise). */
export function expectNearLinear(make: (n: number) => () => unknown, n = 4000, maxMs = 1500): void {
  const small = timed(make(n));
  const big = timed(make(n * 4));
  if (big.ms > maxMs) throw new Error(`too slow: ${big.ms.toFixed(0)}ms for size ${n * 4}`);
  // Quadratic would be ~16x; allow 12x on top of a 20ms noise floor.
  if (big.ms > small.ms * 12 + 20)
    throw new Error(`superlinear: ${small.ms.toFixed(1)}ms -> ${big.ms.toFixed(1)}ms for 4x input`);
}
