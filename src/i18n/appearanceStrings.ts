import { registerStrings } from "./core";

/** Strings of the theme builder and device tools (Phase 7a/7d). Own lazy chunk; fetched when Appearance opens. */
const appearance = {
  en: () => import("./appearance/en"),
  ar: () => import("./appearance/ar"),
  fr: () => import("./appearance/fr"),
};
export const loadAppearanceStrings = () => registerStrings(appearance);
