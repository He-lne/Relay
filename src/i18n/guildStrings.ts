import { registerStrings } from "./core";

/** Strings for the servers UI. Three packs so separate areas can be edited independently; fetched when the first server opens. */
const shell = {
  en: () => import("./guilds/shell.en"),
  ar: () => import("./guilds/shell.ar"),
  fr: () => import("./guilds/shell.fr"),
};
const chan = {
  en: () => import("./guilds/chan.en"),
  ar: () => import("./guilds/chan.ar"),
  fr: () => import("./guilds/chan.fr"),
};
const manage = {
  en: () => import("./guilds/manage.en"),
  ar: () => import("./guilds/manage.ar"),
  fr: () => import("./guilds/manage.fr"),
};
const search = {
  en: () => import("./guilds/search.en"),
  ar: () => import("./guilds/search.ar"),
  fr: () => import("./guilds/search.fr"),
};
const voice = {
  en: () => import("./guilds/voice.en"),
  ar: () => import("./guilds/voice.ar"),
  fr: () => import("./guilds/voice.fr"),
};
const video = {
  en: () => import("./guilds/video.en"),
  ar: () => import("./guilds/video.ar"),
  fr: () => import("./guilds/video.fr"),
};
const rich = {
  en: () => import("./guilds/rich.en"),
  ar: () => import("./guilds/rich.ar"),
  fr: () => import("./guilds/rich.fr"),
};
export const loadGuildStrings = () =>
  Promise.all([
    registerStrings(shell),
    registerStrings(chan),
    registerStrings(manage),
    registerStrings(search),
    registerStrings(voice),
    registerStrings(video),
    registerStrings(rich),
  ]).then(() => {});
