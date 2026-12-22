import { registerStrings } from "./core";

/** Strings for the servers UI. Three packs so separate areas can be edited independently; fetched when the first server opens. */
const pack = (name: "shell" | "chan" | "manage") => ({
  en: () => import(`./guilds/${name}.en`),
  ar: () => import(`./guilds/${name}.ar`),
  fr: () => import(`./guilds/${name}.fr`),
});
export const loadGuildStrings = () =>
  Promise.all([registerStrings(pack("shell")), registerStrings(pack("chan")), registerStrings(pack("manage"))]).then(
    () => {},
  );
