import { useEffect, useState } from "react";
import { useDynamicT } from "../i18n";
import { currentBanner, dismissBanner, install, onInstallChange } from "../lib/pwaInstall";
import { DownloadIcon } from "./ui";

const btn =
  "flex min-h-11 min-w-11 items-center justify-center rounded-xl px-4 text-sm font-semibold transition hover:opacity-90";

/** One-time dismissible banner, from the second visit. Dismissing snoozes it for 30 days. */
export function InstallPrompt() {
  const t = useDynamicT();
  const [kind, setKind] = useState(currentBanner);
  useEffect(() => onInstallChange(() => setKind(currentBanner())), []);
  if (!kind) return null;
  return (
    <div
      role="region"
      aria-label={t("pwa.install.title")}
      data-testid="install-banner"
      className="fade-in fixed inset-x-3 bottom-4 z-[55] mx-auto flex max-w-md items-center gap-3 rounded-2xl bg-white p-3 text-sm shadow-lg ring-1 ring-zinc-200 dark:bg-zinc-800 dark:ring-zinc-700"
    >
      <DownloadIcon className="size-5 shrink-0 text-accent" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-zinc-900 dark:text-white">{t("pwa.install.title")}</p>
        <p className="text-zinc-600 dark:text-zinc-300">
          {kind === "ios" ? t("pwa.install.iosBody") : t("pwa.install.body")}
        </p>
      </div>
      {kind === "prompt" && (
        <button onClick={() => void install()} className={`${btn} bg-accent text-accent-ink`}>
          {t("pwa.install.action")}
        </button>
      )}
      <button onClick={dismissBanner} className={`${btn} text-zinc-600 dark:text-zinc-300`}>
        {kind === "ios" ? t("pwa.install.iosDone") : t("pwa.install.later")}
      </button>
    </div>
  );
}
