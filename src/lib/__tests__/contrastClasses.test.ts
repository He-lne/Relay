import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === "__tests__" ? [] : walk(p)) : /\.tsx?$/.test(n) ? [p] : [];
  });

describe("light-mode contrast", () => {
  it("never uses bare text-zinc-400 (2.6:1 on white); use the text-muted token", () => {
    const bad = walk("src").filter((p) => /(^|[^:a-z-])text-zinc-400/.test(readFileSync(p, "utf8")));
    expect(bad).toEqual([]);
  });
});
