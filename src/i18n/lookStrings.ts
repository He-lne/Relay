import { registerStrings } from "./core";

/** Profile look editor and card links. Own lazy chunk, loaded with the social strings. */
const look = {
  en: () => import("./look/en"),
  ar: () => import("./look/ar"),
  fr: () => import("./look/fr"),
};
export const loadLookStrings = () => registerStrings(look);
