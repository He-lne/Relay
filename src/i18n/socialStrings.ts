import { registerStrings } from "./core";
import { loadLookStrings } from "./lookStrings";

/** Profile card, nicknames and notification levels (Phase 7b/7c). Own lazy chunk, fetched where the server and profile UI mounts. */
const social = {
  en: () => import("./social/en"),
  ar: () => import("./social/ar"),
  fr: () => import("./social/fr"),
};
export const loadSocialStrings = () => Promise.all([registerStrings(social), loadLookStrings()]).then(() => undefined);
