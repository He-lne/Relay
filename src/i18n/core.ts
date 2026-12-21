import { useSyncExternalStore } from "react";
import { en, type BaseKey } from "./en";

export const LOCALES = ["en", "ar", "fr"] as const;
export type Locale = (typeof LOCALES)[number];
export type Direction = "ltr" | "rtl";

/** Each language's own name; shown as-is in the picker so people can always find theirs. */
export const LOCALE_NAMES: Record<Locale, string> = { en: "English", ar: "العربية", fr: "Français" };
const STORAGE_KEY = "relay.locale";
const DIGITS_KEY = "relay.arabicDigits";

/** Every language file is one of these; the vitest suite checks its keys against en.ts. */
export type Dict = Record<string, string>;
type Params = Record<string, string | number>;

const loaders: Record<Exclude<Locale, "en">, () => Promise<{ default: Dict }>> = {
  ar: () => import("./ar"),
  fr: () => import("./fr"),
};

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

/** The BCP 47 tag handed to Intl; "-u-nu-latn" keeps Western digits in Arabic unless the user opts in. */
export function intlLocale(): string {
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
export function translate(key: BaseKey, params?: Params): string {
  let id: string = key;
  if (params && typeof params.count === "number") {
    const form = `${key}_${pluralRules.select(params.count)}`;
    id = form in dict ? form : `${key}_other`;
  }
  const text = dict[id] ?? (en as Dict)[id] ?? key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (_, name: string) => {
    const v = params[name];
    return v === undefined ? `{${name}}` : typeof v === "number" ? formatNumber(v) : v;
  });
}

export type TFunction = typeof translate;

/** Re-renders the component when the language changes. */
export function useT(): TFunction {
  useSyncExternalStore(subscribe, getVersion);
  return translate;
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
