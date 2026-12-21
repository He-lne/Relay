import { registerStrings } from "./core";

/** The Settings strings (generated page + the tabs): small chunks, fetched only when Settings opens. */
const page = {
  en: () => import("./settings/en"),
  ar: () => import("./settings/ar"),
  fr: () => import("./settings/fr"),
};
const tabs = {
  en: () => import("./tabs/en"),
  ar: () => import("./tabs/ar"),
  fr: () => import("./tabs/fr"),
};
export const loadSettingsStrings = () => Promise.all([registerStrings(page), registerStrings(tabs)]).then(() => {});
