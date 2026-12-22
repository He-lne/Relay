import { registerStrings } from "./core";

/** Moderation UI strings (Phase 8). Own lazy chunk per language, fetched with the servers area. */
const moderation = {
  en: () => import("./moderation/en"),
  ar: () => import("./moderation/ar"),
  fr: () => import("./moderation/fr"),
};
export const loadModStrings = () => registerStrings(moderation);
