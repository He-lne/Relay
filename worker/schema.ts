import { HttpError, readJson } from "./http";

/**
 * Tiny dependency-free request validator. Rejects unknown fields, wrong types and out-of-range values with a 400,
 * and caps the body size before JSON.parse. Every rule is data, so a route reads like its own documentation.
 */
export interface Rule<T> {
  readonly parse: (value: unknown, path: string) => T;
  readonly optional?: boolean;
}

function bad(path: string, why: string): never {
  throw new HttpError(400, `Invalid ${path || "request"}: ${why}.`);
}

/** Text with a maximum length (UTF-16 units). Trimmed unless `raw`. */
export function string(max: number, opts: { min?: number; raw?: boolean; pattern?: RegExp } = {}): Rule<string> {
  return {
    parse(v, path) {
      if (typeof v !== "string") return bad(path, "expected text");
      const out = opts.raw ? v : v.trim();
      if (out.length > max) return bad(path, `at most ${max} characters`);
      if (out.length < (opts.min ?? 0)) return bad(path, `at least ${opts.min} characters`);
      if (opts.pattern && !opts.pattern.test(out)) return bad(path, "wrong format");
      return out;
    },
  };
}

/** A whole number in [min, max]. */
export function int(min: number, max: number): Rule<number> {
  return {
    parse(v, path) {
      if (typeof v !== "number" || !Number.isSafeInteger(v)) return bad(path, "expected a whole number");
      if (v < min || v > max) return bad(path, `between ${min} and ${max}`);
      return v;
    },
  };
}

export function bool(): Rule<boolean> {
  return { parse: (v, path) => (typeof v === "boolean" ? v : bad(path, "expected true or false")) };
}

export function oneOf<const T extends readonly string[]>(values: T): Rule<T[number]> {
  return {
    parse: (v, path) => (typeof v === "string" && values.includes(v) ? (v as T[number]) : bad(path, "unknown option")),
  };
}

export function array<T>(item: Rule<T>, max: number): Rule<T[]> {
  return {
    parse(v, path) {
      if (!Array.isArray(v)) return bad(path, "expected a list");
      if (v.length > max) return bad(path, `at most ${max} items`);
      return v.map((x, i) => item.parse(x, `${path}[${i}]`));
    },
  };
}

/** Marks a field as allowed to be missing (or null, which is treated as missing). */
export function optional<T>(rule: Rule<T>): Rule<T | undefined> {
  return { parse: (v, path) => (v === undefined || v === null ? undefined : rule.parse(v, path)), optional: true };
}

type Shape = Record<string, Rule<unknown>>;
type Infer<S extends Shape> = {
  [K in keyof S as undefined extends ReturnType<S[K]["parse"]> ? never : K]: ReturnType<S[K]["parse"]>;
} & {
  [K in keyof S as undefined extends ReturnType<S[K]["parse"]> ? K : never]?: Exclude<
    ReturnType<S[K]["parse"]>,
    undefined
  >;
};

/** An object with exactly these fields. Anything else is rejected. */
export function object<S extends Shape>(shape: S): Rule<Infer<S>> {
  return {
    parse(v, path) {
      if (typeof v !== "object" || v === null || Array.isArray(v)) return bad(path, "expected an object");
      const input = v as Record<string, unknown>;
      for (const key of Object.keys(input)) {
        if (!Object.hasOwn(shape, key)) return bad(path ? `${path}.${key}` : key, "unknown field");
      }
      const out: Record<string, unknown> = {};
      for (const [key, rule] of Object.entries(shape)) {
        const value = rule.parse(Object.hasOwn(input, key) ? input[key] : undefined, path ? `${path}.${key}` : key);
        if (value !== undefined) out[key] = value;
      }
      return out as Infer<S>;
    },
  };
}

/** Reads the JSON body (size-capped first, then parsed) and validates it against `rule`. */
export async function readBody<T>(request: Request, rule: Rule<T>, maxChars = 8_000): Promise<T> {
  return rule.parse(await readJson<unknown>(request, maxChars), "");
}

/** May be missing (left alone) or explicitly null (meaning "clear it"). */
export function optionalNullable<T>(rule: Rule<T>): Rule<T | null | undefined> {
  return { parse: (v, path) => (v === undefined || v === null ? v : rule.parse(v, path)), optional: true };
}

/** A UUID-shaped id (rooms, messages, users). */
export const uuid = string(36, { min: 1, pattern: /^[0-9a-f-]{36}$/ });
