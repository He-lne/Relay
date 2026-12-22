import { settingsStore } from "./settingsStore";

/** Clears the custom theme in every layer that can hold it, so the built-in theme settings show again. Never fails. */
export function resetCustomTheme(): void {
  const store = settingsStore();
  store.set("user", "customTheme", "");
  store.set("device", "customTheme", "");
}

export const hasCustomTheme = (): boolean => {
  const v = settingsStore().resolved().customTheme?.value;
  return typeof v === "string" && v !== "";
};
