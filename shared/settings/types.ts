/** Where a value can live. Later (more specific) scopes win over earlier ones where the setting allows them. */
const SCOPES = [
  "app",
  "server",
  "category",
  "channel",
  "thread",
  "user",
  "userServer",
  "userChannel",
  "device",
] as const;
export type Scope = (typeof SCOPES)[number];

/** Who may write a setting at a shared scope (app/server/category/channel/thread). Own scopes always need just "user". */
export const RANKS = ["user", "moderator", "admin", "owner"] as const;
export type Rank = (typeof RANKS)[number];

export const SECTIONS = [
  "appearance",
  "text",
  "chat",
  "notifications",
  "voice",
  "privacy",
  "security",
  "presence",
  "language",
  "app",
] as const;
export type SectionId = (typeof SECTIONS)[number];

export type SettingValue = boolean | number | string | string[];
export type Values = Record<string, SettingValue>;

interface Base {
  /** Stable key, never renamed (stored in blobs and exports). */
  key: string;
  section: SectionId;
  /** Scopes where this setting may hold a value. Must not be empty. */
  scopes: readonly Scope[];
  /** Minimum rank to write it at a shared scope. Defaults to "admin" (app scope always needs "owner"). */
  permission?: Rank;
  /** false: never leaves the device (hardware, zoom). Device-scope values are always local. */
  sync: boolean;
  /** English words people may type to find it (other languages search the translated label). */
  synonyms: readonly string[];
  /** Needs a confirmation and an audit-log entry when changed. */
  dangerous?: boolean;
  /** Stored and synced like any setting, but edited elsewhere (e.g. a real device picker), so the settings page skips it. */
  pageHidden?: boolean;
}

interface BoolDef extends Base {
  type: "bool";
  default: boolean;
}
interface EnumDef extends Base {
  type: "enum";
  options: readonly string[];
  default: string;
}
interface NumberDef extends Base {
  type: "number";
  min: number;
  max: number;
  step: number;
  default: number;
  unit?: "px" | "percent" | "minutes";
}
interface StringDef extends Base {
  type: "string";
  maxLength: number;
  default: string;
  /** Extra check: "timeZone" (auto or an IANA zone), "theme" ("" or a valid custom-theme document). */
  format?: "timeZone" | "theme";
}
interface ColorDef extends Base {
  type: "color";
  /** accent: palette name or #rrggbb. bubble: also the named gradients. */
  palette: "accent" | "bubble";
  default: string;
}
interface ListDef extends Base {
  type: "list";
  maxItems: number;
  itemMaxLength: number;
  default: string[];
  /** Extra per-item check: "theme" (each item a valid theme document), "flag" (a known experimental flag). */
  format?: "theme" | "flag";
}

export type SettingDef = BoolDef | EnumDef | NumberDef | StringDef | ColorDef | ListDef;

/** i18n keys of one setting. Strings live in src/i18n, one per language. */
export const labelKey = (key: string) => `settings.${key}.label`;
export const helpKey = (key: string) => `settings.${key}.help`;
export const optionKey = (key: string, option: string) => `settings.${key}.option.${option}`;
export const sectionKey = (id: SectionId) => `settings.section.${id}`;
