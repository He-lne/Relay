import { useSyncExternalStore } from "react";
import { useDynamicT } from "../../i18n";
import { hasCustomTheme, resetCustomTheme } from "../../lib/themeReset";
import { settingsStore } from "../../lib/settingsStore";

const FALLBACK = "Reset to default theme";

/**
 * Always reachable (Settings list), even when a bad theme is active: while a custom theme is on it is drawn with fixed
 * colours that do not come from the theme, so it stays readable. It only clears the custom theme.
 */
export function ResetThemeButton() {
  useSyncExternalStore(settingsStore().subscribe, settingsStore().getSnapshot);
  const active = hasCustomTheme();
  const text = useDynamicT()("appearance.reset");
  const label = text === "appearance.reset" ? FALLBACK : text;
  return (
    <button
      type="button"
      onClick={resetCustomTheme}
      data-testid="reset-theme"
      className="flex min-h-11 w-full items-center justify-center rounded-xl px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2"
      style={
        active
          ? { background: "#ffffff", color: "#111111", border: "2px solid #111111", outlineColor: "#111111" }
          : undefined
      }
    >
      {label}
    </button>
  );
}
