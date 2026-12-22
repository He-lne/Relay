import { lazy, Suspense, useEffect, useState } from "react";
import { useDynamicT } from "../../i18n";
import { loadAppearanceStrings } from "../../i18n/appearanceStrings";
import { Spinner } from "../ui";

const ThemeBuilder = lazy(() => import("./ThemeBuilder"));
const DeviceTools = lazy(() => import("./DeviceTools"));

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** A disclosure that only fetches its (lazy) content the first time it is opened. */
function Disclosure({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="rounded-2xl border border-zinc-200 p-3 dark:border-zinc-800"
      onToggle={(e) => e.currentTarget.open && setOpened(true)}
    >
      <summary className={`flex min-h-11 cursor-pointer flex-col justify-center text-sm font-semibold ${focusRing}`}>
        {title}
        <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">{hint}</span>
      </summary>
      {opened && (
        <div className="mt-3">
          <Suspense
            fallback={
              <p role="status" className="flex items-center gap-2 text-sm text-zinc-500">
                <Spinner />
              </p>
            }
          >
            {children}
          </Suspense>
        </div>
      )}
    </details>
  );
}

/** Theme builder + device tools, for the Appearance tab and the generated settings page. */
export function AppearanceTools({ only }: { only?: "theme" | "device" }) {
  const t = useDynamicT();
  useEffect(() => void loadAppearanceStrings(), []);
  return (
    <div className="space-y-4" data-testid="appearance-tools">
      {only !== "device" && (
        <Disclosure title={t("appearance.builder.title")} hint={t("appearance.builder.hint")}>
          <ThemeBuilder />
        </Disclosure>
      )}
      {only !== "theme" && (
        <Disclosure title={t("appearance.device.title")} hint={t("appearance.device.hint")}>
          <DeviceTools />
        </Disclosure>
      )}
    </div>
  );
}
