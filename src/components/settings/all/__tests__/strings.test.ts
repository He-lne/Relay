import { describe, expect, it } from "vitest";
import { GRADIENTS, PALETTE } from "../../../../../shared/types";
import { REGISTRY, helpKey, labelKey, optionKey, sectionKey, SECTIONS } from "../../../../../shared/settings";
import { en } from "../../../../i18n/en";
import settingsEn from "../../../../i18n/settings/en";

const all: Record<string, string> = { ...(en as Record<string, string>), ...settingsEn };

describe("generated page strings cover the whole registry", () => {
  it("has a label and help for every setting", () => {
    for (const d of REGISTRY) {
      expect(all[labelKey(d.key)], labelKey(d.key)).toBeTruthy();
      expect(all[helpKey(d.key)], helpKey(d.key)).toBeTruthy();
    }
  });
  it("names every enum option", () => {
    for (const d of REGISTRY)
      if (d.type === "enum") for (const o of d.options) expect(all[optionKey(d.key, o)], `${d.key}.${o}`).toBeTruthy();
  });
  it("names every section, scope and color", () => {
    for (const s of SECTIONS) expect(all[sectionKey(s)], s).toBeTruthy();
    for (const c of [...Object.keys(PALETTE), ...Object.keys(GRADIENTS)])
      expect(all[`settings.color.${c}`], c).toBeTruthy();
    for (const d of REGISTRY) for (const sc of d.scopes) expect(all[`settings.scope.${sc}`], sc).toBeTruthy();
  });
});
