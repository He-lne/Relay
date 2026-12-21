import { REGISTRY } from "./registry";
import { helpKey, labelKey, optionKey, SECTIONS, sectionKey } from "./types";
import { PRESETS } from "./engine";

/**
 * Every i18n string the settings screens need, in all three languages (en, ar, fr):
 * one label and one help text per setting, one name per enum option, section titles, preset names.
 * A test fails if the registry grows and a language file does not follow.
 */
export function requiredI18nKeys(): string[] {
  const keys: string[] = [];
  for (const d of REGISTRY) {
    keys.push(labelKey(d.key), helpKey(d.key));
    if (d.type === "enum") for (const o of d.options) keys.push(optionKey(d.key, o));
  }
  for (const s of SECTIONS) keys.push(sectionKey(s));
  for (const p of PRESETS) keys.push(p.labelKey);
  return keys;
}
