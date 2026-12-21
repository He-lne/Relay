import { registerStrings } from "./core";

/** The generated Settings page's strings: three small chunks, fetched only when that page opens. */
export const loadSettingsStrings = () =>
  registerStrings({
    en: () => import("./settings/en"),
    ar: () => import("./settings/ar"),
    fr: () => import("./settings/fr"),
  });
