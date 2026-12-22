/**
 * Safe SQL composition. Values always go through `.bind()`; the only things allowed inside a query text are
 * constant fragments made with `frag("...")` (a string literal, enforced by .semgrep/sql.yml) and
 * placeholder lists made by `marks()`. `sql` accepts nothing else, so user input can't reach the query text.
 */
declare const FRAGMENT: unique symbol;

export interface Frag {
  readonly [FRAGMENT]: true;
  readonly text: string;
}

/** A constant piece of SQL. The argument must be a string literal (semgrep fails the build otherwise). */
export function frag(text: string): Frag {
  return { text } as unknown as Frag;
}

/** Numbered placeholders `?1,?2,...` for an IN (...) list, e.g. `marks(3)` is `?1,?2,?3`. */
export function marks(count: number, first = 1): Frag {
  if (!Number.isInteger(count) || count < 1 || count > 500) throw new RangeError("Bad placeholder count.");
  // nosemgrep: relay-sql-frag-not-literal -- built from an integer only
  return frag(Array.from({ length: count }, (_, i) => `?${first + i}`).join(","));
}

/** Joins fragments with a constant separator (for building UPDATE ... SET lists). */
export function joinFrags(parts: Frag[], separator: ", " | " AND " | " OR " = ", "): Frag {
  // nosemgrep: relay-sql-frag-not-literal -- joins other fragments with a constant separator
  return frag(parts.map((p) => p.text).join(separator));
}

/** Template tag: interpolations must be `Frag`s, so the result is built only from constant text. */
export function sql(strings: TemplateStringsArray, ...parts: Frag[]): string {
  let out = strings[0];
  parts.forEach((p, i) => {
    out += p.text + strings[i + 1];
  });
  return out;
}
