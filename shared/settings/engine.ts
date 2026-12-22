import { isAccentColor, isBubbleStyle } from "../types/colors";
import { isValidThemeJson } from "../theme/schema";
import { EXPERIMENTAL_FLAGS } from "./flags";
import { defaults, getDef, REGISTRY } from "./registry";
import { RANKS, type Rank, type Scope, type SectionId, type SettingDef, type SettingValue, type Values } from "./types";

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

type Checked = { ok: true; value: SettingValue } | { ok: false; reason: string };
const bad = (reason: string): Checked => ({ ok: false, reason });

/** "auto" or a zone the runtime knows. */
export function isTimeZone(v: string): boolean {
  if (v === "auto") return true;
  if (!/^[A-Za-z0-9_+\-/]{1,64}$/.test(v)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

/** Checks one value against its definition. `clamp` pulls numbers into range instead of rejecting them. */
export function checkValue(def: SettingDef, v: unknown, clamp = false): Checked {
  switch (def.type) {
    case "bool":
      return typeof v === "boolean" ? { ok: true, value: v } : bad("expected true or false");
    case "enum":
      return typeof v === "string" && def.options.includes(v) ? { ok: true, value: v } : bad("not an allowed option");
    case "number": {
      if (typeof v !== "number" || !Number.isFinite(v)) return bad("expected a number");
      if (!clamp && (v < def.min || v > def.max)) return bad(`must be ${def.min} to ${def.max}`);
      const inRange = Math.min(def.max, Math.max(def.min, v));
      const stepped = def.min + Math.round((inRange - def.min) / def.step) * def.step;
      return { ok: true, value: Math.min(def.max, Number(stepped.toFixed(6))) };
    }
    case "string":
      if (typeof v !== "string") return bad("expected text");
      if (v.length > def.maxLength) return bad(`at most ${def.maxLength} characters`);
      if (def.format === "theme" && !isValidThemeJson(v)) return bad("not a valid theme");
      if (def.format === "timeZone" && !isTimeZone(v)) return bad("not a time zone");
      return { ok: true, value: v };
    case "color": {
      const valid = def.palette === "accent" ? isAccentColor(v) : isBubbleStyle(v);
      return valid ? { ok: true, value: v as string } : bad("not a valid color");
    }
    case "list":
      if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return bad("expected a list of text");
      if (v.length > def.maxItems) return bad(`at most ${def.maxItems} items`);
      if (v.some((x: string) => x.length > def.itemMaxLength))
        return bad(`items at most ${def.itemMaxLength} characters`);
      if (def.format === "theme" && v.some((x: string) => x === "" || !isValidThemeJson(x)))
        return bad("not a valid theme");
      if (def.format === "flag" && v.some((x: string) => !(EXPERIMENTAL_FLAGS as readonly string[]).includes(x)))
        return bad("unknown flag");
      return { ok: true, value: [...v] };
  }
}

export const isModifiedValue = (def: SettingDef, v: unknown) => JSON.stringify(v) !== JSON.stringify(def.default);

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

const SHARED_MIN: Partial<Record<Scope, Rank>> = {
  app: "owner",
  server: "admin",
  category: "moderator",
  channel: "moderator",
  thread: "moderator",
};
const rankIndex = (r: Rank) => RANKS.indexOf(r);

/** Lowest rank allowed to write this setting at this scope (own scopes: anyone signed in). */
export function minRank(def: SettingDef, scope: Scope): Rank {
  const base = SHARED_MIN[scope];
  if (!base) return "user";
  const wanted = def.permission ?? "admin";
  return rankIndex(wanted) > rankIndex(base) ? wanted : base;
}

type WriteCheck = { ok: true } | { ok: false; reason: "unknown" | "scope" | "permission" };

/** May somebody of `rank` write `key` at `scope`? App scope is always owner-only. */
export function canWrite(key: string, scope: Scope, rank: Rank): WriteCheck {
  const def = getDef(key);
  if (!def) return { ok: false, reason: "unknown" };
  if (!def.scopes.includes(scope)) return { ok: false, reason: "scope" };
  return rankIndex(rank) >= rankIndex(minRank(def, scope)) ? { ok: true } : { ok: false, reason: "permission" };
}

// ---------------------------------------------------------------------------
// Resolving: most specific scope wins, locks from above are honoured
// ---------------------------------------------------------------------------

const PRECEDENCE: readonly Scope[] = [
  "app",
  "server",
  "category",
  "channel",
  "thread",
  "user",
  "userServer",
  "userChannel",
  "device",
];

export interface Layer {
  scope: Scope;
  values: Values;
  /** Shared scopes only: keys that lower scopes may not override (the owner/admin pins them). */
  locked?: readonly string[];
}

export interface Resolved {
  value: SettingValue;
  /** The scope that supplied the value, or "default". */
  source: Scope | "default";
}

/**
 * The effective value of every setting. Layers may be given in any order; each is applied in
 * PRECEDENCE order. Unknown keys, scopes the setting does not allow, invalid values and keys locked
 * by a higher layer are ignored (never trusted), so a bad blob cannot break the app.
 */
export function resolveAll(layers: readonly Layer[]): Record<string, Resolved> {
  const out: Record<string, Resolved> = {};
  for (const d of REGISTRY) out[d.key] = { value: d.default, source: "default" };
  const locked = new Set<string>();
  const ordered = [...layers].sort((a, b) => PRECEDENCE.indexOf(a.scope) - PRECEDENCE.indexOf(b.scope));
  for (const layer of ordered) {
    for (const [key, raw] of Object.entries(layer.values)) {
      const def = getDef(key);
      if (!def || !def.scopes.includes(layer.scope) || locked.has(key)) continue;
      const checked = checkValue(def, raw, true);
      if (checked.ok) out[key] = { value: checked.value, source: layer.scope };
    }
    for (const key of layer.locked ?? []) if (getDef(key)?.scopes.includes(layer.scope)) locked.add(key);
  }
  return out;
}

export function resolve(key: string, layers: readonly Layer[]): Resolved | undefined {
  return getDef(key) ? resolveAll(layers)[key] : undefined;
}

// ---------------------------------------------------------------------------
// Writing one value (immutable)
// ---------------------------------------------------------------------------

type SetResult = { ok: true; values: Values } | { ok: false; reason: string };

/** Sets a key in a layer, enforcing registry, scope, permission and range. Setting the default removes the key. */
export function setValue(values: Values, scope: Scope, key: string, value: unknown, rank: Rank): SetResult {
  const allowed = canWrite(key, scope, rank);
  if (!allowed.ok) return { ok: false, reason: allowed.reason };
  const def = getDef(key)!;
  const checked = checkValue(def, value);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  const next = { ...values };
  if (isModifiedValue(def, checked.value)) next[key] = checked.value;
  else delete next[key];
  return { ok: true, values: next };
}

// ---------------------------------------------------------------------------
// Search and "modified" filter
// ---------------------------------------------------------------------------

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Finds settings by name, help text or synonym; every word typed must match something. `t` translates i18n keys. */
export function search(query: string, t: (key: string) => string, within?: readonly SettingDef[]): SettingDef[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const pool = within ?? REGISTRY;
  if (words.length === 0) return [...pool];
  return pool.filter((d) => {
    const hay = fold([t(`settings.${d.key}.label`), t(`settings.${d.key}.help`), d.key, ...d.synonyms].join(" ")).split(
      /[^\p{L}\p{N}]+/u,
    );
    return words.every((w) => hay.some((h) => h.startsWith(w)));
  });
}

/** Keys in this layer whose value differs from the default. */
export function modifiedKeys(values: Values): string[] {
  return Object.entries(values)
    .filter(([k, v]) => {
      const d = getDef(k);
      return d && isModifiedValue(d, v);
    })
    .map(([k]) => k);
}

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------

export const resetKey = (values: Values, key: string): Values => {
  const next = { ...values };
  delete next[key];
  return next;
};

export function resetSection(values: Values, section: SectionId): Values {
  const next = { ...values };
  for (const d of REGISTRY) if (d.section === section) delete next[d.key];
  return next;
}

export const resetAll = (): Values => ({});

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

export interface Preset {
  id: string;
  /** i18n key: settings.preset.<id> */
  labelKey: string;
  values: Values;
}

export const PRESETS: readonly Preset[] = [
  { id: "default", labelKey: "settings.preset.default", values: {} },
  {
    id: "quiet",
    labelKey: "settings.preset.quiet",
    values: { sounds: false, animations: false, notificationPreview: false },
  },
  {
    id: "private",
    labelKey: "settings.preset.private",
    values: { sendTyping: false, linkPreviews: false, notificationPreview: false, lastSeen: "nobody" },
  },
  {
    id: "compact",
    labelKey: "settings.preset.compact",
    values: { density: "compact", messageSize: 14, bubbleRadius: 10, avatarShape: "rounded", chatWidth: "wide" },
  },
];

/** Applies a preset on top of the current values (a preset only lists what it changes). */
export function applyPreset(values: Values, presetId: string): Values | null {
  const preset = PRESETS.find((p) => p.id === presetId);
  if (!preset) return null;
  if (preset.id === "default") return {};
  return { ...values, ...preset.values };
}

// ---------------------------------------------------------------------------
// Export / import (one scope layer as JSON)
// ---------------------------------------------------------------------------

const EXPORT_FORMAT = "relay-settings";
const EXPORT_VERSION = 1;
const MAX_IMPORT_CHARS = 32_000;

export function exportValues(values: Values, scope: Scope): string {
  const clean: Values = {};
  for (const k of modifiedKeys(values)) clean[k] = values[k];
  return JSON.stringify({ format: EXPORT_FORMAT, version: EXPORT_VERSION, scope, values: clean }, null, 2);
}

type ImportResult =
  { ok: true; values: Values; dangerous: string[] } | { ok: false; errors: { key: string; reason: string }[] };

/**
 * Parses an export. All or nothing: any unknown key, wrong scope, bad value or lack of permission
 * rejects the whole file and lists every problem. `dangerous` lists keys the UI must confirm.
 */
export function importValues(json: string, scope: Scope, rank: Rank): ImportResult {
  const fail = (key: string, reason: string): ImportResult => ({ ok: false, errors: [{ key, reason }] });
  if (typeof json !== "string" || json.length > MAX_IMPORT_CHARS) return fail("", "file too large");
  let doc: unknown;
  try {
    doc = JSON.parse(json);
  } catch {
    return fail("", "not valid JSON");
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return fail("", "not a settings file");
  const d = doc as Record<string, unknown>;
  if (d.format !== EXPORT_FORMAT || d.version !== EXPORT_VERSION) return fail("", "unsupported format or version");
  if (d.scope !== scope) return fail("scope", `file is for the ${String(d.scope)} scope`);
  if (!d.values || typeof d.values !== "object" || Array.isArray(d.values)) return fail("values", "missing values");

  const errors: { key: string; reason: string }[] = [];
  const values: Values = {};
  const dangerous: string[] = [];
  for (const [key, raw] of Object.entries(d.values as Record<string, unknown>)) {
    const allowed = canWrite(key, scope, rank);
    if (!allowed.ok) {
      errors.push({ key, reason: allowed.reason });
      continue;
    }
    const def = getDef(key)!;
    const checked = checkValue(def, raw);
    if (!checked.ok) errors.push({ key, reason: checked.reason });
    else {
      values[key] = checked.value;
      if (def.dangerous) dangerous.push(key);
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, values, dangerous };
}

export { defaults };
