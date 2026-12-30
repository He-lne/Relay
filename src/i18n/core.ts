import { useSyncExternalStore } from "react";
import { en, type BaseKey } from "./en";

export const LOCALES = ["en", "ar", "fr", "zh"] as const;
export type Locale = (typeof LOCALES)[number];
export type Direction = "ltr" | "rtl";

/** Each language's own name; shown as-is in the picker so people can always find theirs. */
export const LOCALE_NAMES: Record<Locale, string> = { en: "English", ar: "العربية", fr: "Français", zh: "简体中文" };
const STORAGE_KEY = "relay.locale";
const DIGITS_KEY = "relay.arabicDigits";

/** Every language file is one of these; the vitest suite checks its keys against en.ts. */
export type Dict = Record<string, string>;
type Params = Record<string, string | number>;

const loaders: Record<Exclude<Locale, "en">, () => Promise<{ default: Dict }>> = {
  ar: () => import("./ar"),
  fr: () => import("./fr"),
  zh: () => import("./zh"),
};

/** Extra string packs (such as the generated Settings page) that load on demand, one chunk per language. */
export type PackLoaders = {
  en: () => Promise<{ default: Dict }>;
} & Partial<Record<Exclude<Locale, "en">, () => Promise<{ default: Dict }>>>;
const packs: PackLoaders[] = [];
let extra: Dict = {};
let extraEn: Dict = {};

async function buildExtra(l: Locale) {
  // Packs can be registered while a build is in flight (Settings registers two at once): rebuild until stable,
  // so a slower, older build can never overwrite a newer one with fewer packs.
  for (;;) {
    const list = packs.slice();
    const [mine, base] = await Promise.all([
      Promise.all(list.map((p) => (p[l] ?? p.en)())),
      l === "en" ? null : Promise.all(list.map((p) => p.en())),
    ]);
    if (list.length !== packs.length) continue;
    extra = Object.assign({}, ...mine.map((m) => m.default));
    extraEn = base ? Object.assign({}, ...base.map((m) => m.default)) : extra;
    return;
  }
}

/** Adds a string pack for the current and every later language. Safe to call again. */
export async function registerStrings(loaders: PackLoaders): Promise<void> {
  if (packs.includes(loaders)) return;
  packs.push(loaders);
  await buildExtra(locale);
  emit();
}

let locale: Locale = "en";
let dict: Dict = en;
let arabicDigits = false;
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version++;
  listeners.forEach((l) => l());
};

export const isLocale = (v: unknown): v is Locale => LOCALES.includes(v as Locale);
export const directionOf = (l: Locale): Direction => (l === "ar" ? "rtl" : "ltr");

/** The saved language, else the device language when we have it, else English. */
export function detectLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch {
    /* storage blocked */
  }
  for (const tag of navigator.languages ?? [navigator.language]) {
    const base = tag?.toLowerCase().split("-")[0];
    if (isLocale(base)) return base;
  }
  return "en";
}

function applyToDocument(l: Locale) {
  const root = document.documentElement;
  root.lang = l;
  root.dir = directionOf(l);
}

/** Loads a language (ar and fr are separate chunks), then switches to it. */
export async function setLocale(next: Locale, persist = true): Promise<void> {
  if (next !== "en") dict = (await loaders[next]()).default;
  else dict = en;
  if (packs.length) await buildExtra(next);
  locale = next;
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* storage blocked */
    }
  }
  applyToDocument(next);
  resetFormatters();
  emit();
}

/** Call once before the first render so the page never flashes in the wrong language. */
export function initI18n(): Promise<void> {
  try {
    arabicDigits = localStorage.getItem(DIGITS_KEY) === "1";
  } catch {
    /* storage blocked */
  }
  return setLocale(detectLocale(), false);
}

export const getLocale = () => locale;
export const getDirection = () => directionOf(locale);

export function setArabicDigits(on: boolean) {
  arabicDigits = on;
  try {
    localStorage.setItem(DIGITS_KEY, on ? "1" : "0");
  } catch {
    /* storage blocked */
  }
  resetFormatters();
  emit();
}
export const getArabicDigits = () => arabicDigits;

/** The numberFormat setting: "auto" keeps the language default (and the Arabic digits toggle); "latn"/"arab" force a numbering system. */
let numbering: "auto" | "latn" | "arab" = "auto";
export function setNumbering(n: "auto" | "latn" | "arab") {
  if (n === numbering) return;
  numbering = n;
  resetFormatters();
  emit();
}

/** The BCP 47 tag handed to Intl; "-u-nu-latn" keeps Western digits in Arabic unless the user opts in. */
export function intlLocale(): string {
  if (numbering !== "auto") return `${locale}-u-nu-${numbering}`;
  if (locale === "ar") return arabicDigits ? "ar-u-nu-arab" : "ar-u-nu-latn";
  return locale;
}

// ---------- Interpolation and plurals ----------

let pluralRules = new Intl.PluralRules("en");
const resetFormatters = () => {
  pluralRules = new Intl.PluralRules(locale);
  numberFmt = null;
};

/** `{name}` placeholders. Plural forms live in keys named `base_one`, `base_other`, ... and are chosen by `count`. */
export const translate = (key: BaseKey, params?: Params): string => lookup(key, params);

/** Same, for keys built at run time (one per registry entry) that live in a string pack. */
export const translateDynamic = (key: string, params?: Params): string => lookup(key, params);

function lookup(key: string, params?: Params): string {
  let id = key;
  if (params && typeof params.count === "number") {
    const form = `${key}_${pluralRules.select(params.count)}`;
    const has = (k: string) => k in dict || k in extra;
    id = has(form) ? form : has(`${key}_other`) || !has(key) ? `${key}_other` : key;
  }
  const text = dict[id] ?? extra[id] ?? (en as Dict)[id] ?? extraEn[id] ?? key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (_, name: string) => {
    const v = params[name];
    return v === undefined ? `{${name}}` : typeof v === "number" ? formatNumber(v) : v;
  });
}

export type TFunction = typeof translate;
export type DynamicT = typeof translateDynamic;

/** Re-renders the component when the language changes. */
export function useT(): TFunction {
  useSyncExternalStore(subscribe, getVersion);
  return translate;
}

/** For pack strings with run-time keys; re-renders on language change. */
export function useDynamicT(): DynamicT {
  useSyncExternalStore(subscribe, getVersion);
  return translateDynamic;
}

/** Locale, direction and digits in one place for components that format or lay out by language. */
export function useLocale() {
  useSyncExternalStore(subscribe, getVersion);
  return { locale, dir: directionOf(locale), arabicDigits, set: setLocale, setArabicDigits };
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}
const getVersion = () => version;

// ---------- Locale-aware numbers and dates ----------

let numberFmt: Intl.NumberFormat | null = null;
export function formatNumber(n: number, options?: Intl.NumberFormatOptions): string {
  if (options) return new Intl.NumberFormat(intlLocale(), options).format(n);
  return (numberFmt ??= new Intl.NumberFormat(intlLocale())).format(n);
}

export function formatDate(ts: number, options: Intl.DateTimeFormatOptions = { dateStyle: "medium" }): string {
  return new Intl.DateTimeFormat(intlLocale(), options).format(ts);
}

export function formatList(items: string[]): string {
  return new Intl.ListFormat(intlLocale(), { style: "long", type: "conjunction" }).format(items);
}
