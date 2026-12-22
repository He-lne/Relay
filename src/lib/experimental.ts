import { EXPERIMENTAL_FLAGS, type ExperimentalFlag } from "../../shared/settings";
import { settingsStore } from "./settingsStore";

/** Is this experimental flag switched on (settings key `experimentalFlags`, device layer)? Unknown names are never on. */
export function experimentalOn(flag: ExperimentalFlag): boolean {
  const v = settingsStore().resolved().experimentalFlags?.value;
  return Array.isArray(v) && (EXPERIMENTAL_FLAGS as readonly string[]).includes(flag) && v.includes(flag);
}
