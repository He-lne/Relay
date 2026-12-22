import { describe, expect, it } from "vitest";
import { frag, joinFrags, marks, sql } from "../sql";

describe("sql helper", () => {
  it("builds from constant fragments only", () => {
    const where = frag("a = ?1");
    expect(sql`SELECT * FROM t WHERE ${where} AND x IN (${marks(3, 2)})`).toBe(
      "SELECT * FROM t WHERE a = ?1 AND x IN (?2,?3,?4)",
    );
  });

  it("joins SET lists", () => {
    expect(joinFrags([frag("a = ?"), frag("b = ?")])).toMatchObject({ text: "a = ?, b = ?" });
  });

  it("rejects absurd placeholder counts", () => {
    expect(() => marks(0)).toThrow();
    expect(() => marks(501)).toThrow();
    expect(() => marks(1.5)).toThrow();
  });
});
