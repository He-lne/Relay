import { registerStrings } from "./core";

export const loadPwaStrings = () =>
  registerStrings({
    en: () => import("./pwa/en"),
    ar: () => import("./pwa/ar"),
    fr: () => import("./pwa/fr"),
  });
