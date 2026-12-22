import { lazy, Suspense, useEffect, useState } from "react";
import type { Me } from "../../../shared/types";
import { intlLocale, useDynamicT } from "../../i18n/core";
import { loadPwaStrings } from "../../i18n/pwaStrings";
import { appVersion } from "../../lib/diagnostics";
import { clearOfflineCache } from "../../lib/offline/clear";
import { outboxFor } from "../../lib/offline/outbox";
import { offlineStore } from "../../lib/offline/store";
import { canInstall, iosHint, install, isInstalled, onInstallChange } from "../../lib/pwaInstall";
import { pushStatus, type PushStatus } from "../../lib/pwaPush";
import { checkNow, lastCheckedAt, runningBuild, updateSnapshot } from "../../lib/swUpdate";
import { ConfirmDialog } from "../Dialogs";
import { DownloadIcon } from "../ui";
import { primaryButton, SectionTitle, StatusLine } from "./settingsShared";

const PushDevices = lazy(() => import("./PushDevices").then((m) => ({ default: m.PushDevices })));
const secondary =
  "flex min-h-11 items-center justify-center gap-2 rounded-xl border border-zinc-300 px-4 py-2.5 text-sm font-semibold " +
  "hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 " +
  "disabled:opacity-50 dark:border-zinc-600 dark:hover:bg-zinc-800";
export const CHANGELOG_URL = "https://github.com/Anas2103/Relay/commits/main";

/** "12 KB" / "1.4 MB" in the person's number format and language. */
const size = (bytes: number) => {
  const mb = bytes >= 1024 * 1024;
  return new Intl.NumberFormat(intlLocale(), {
    style: "unit",
    unit: mb ? "megabyte" : "kilobyte",
    maximumFractionDigits: mb ? 1 : 0,
  }).format(mb ? bytes / 1048576 : Math.max(1, Math.round(bytes / 1024)));
};

type Worker = "loading" | "active" | "waiting" | "none";

/** Settings > About: version, update check, install, offline data and the devices that get push. */
export function AboutPanel({ me }: { me: Me }) {
  const t = useDynamicT();
  const [worker, setWorker] = useState<Worker>(navigator.serviceWorker ? "loading" : "none");
  const [checked, setChecked] = useState(lastCheckedAt());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [cleared, setCleared] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [cache, setCache] = useState<{ rows: number; bytes: number; queued: number } | null>(null);
  const [installable, setInstallable] = useState(canInstall());
  const [push, setPush] = useState<PushStatus | null>(null);

  const measure = () =>
    Promise.all([offlineStore(me.id).stats(), outboxFor(me.id).list()]).then(
      ([s, q]) => setCache({ ...s, queued: q.length }),
      () => setCache({ rows: 0, bytes: 0, queued: 0 }),
    );

  useEffect(() => {
    void loadPwaStrings();
    void navigator.serviceWorker?.getRegistration().then(
      (r) => setWorker(r?.waiting ? "waiting" : r?.active ? "active" : "none"),
      () => setWorker("none"),
    );
    void measure();
    pushStatus().then(setPush, () => setPush("unsupported"));
    return onInstallChange(() => setInstallable(canInstall()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function check() {
    if (busy) return; // aria-disabled, not disabled: focus stays on the button while it works
    setBusy(true);
    setResult(null);
    try {
      await checkNow();
      setChecked(lastCheckedAt());
      const ready = updateSnapshot().status !== "idle";
      if (ready) setWorker("waiting");
      setResult({ kind: "success", text: t(ready ? "pwa.about.updateReady" : "pwa.about.upToDate") });
    } catch {
      setResult({ kind: "error", text: t("pwa.about.checkFailed") });
    } finally {
      setBusy(false);
    }
  }

  /** Throws (so the confirm dialog shows the reason and stays open) when nothing could be cleared. */
  async function clear() {
    const ok = await clearOfflineCache();
    await measure();
    if (!ok) throw new Error(t("pwa.about.clearFailed"));
    setCleared({ kind: "success", text: t("pwa.about.cleared") });
  }

  const time = checked
    ? new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium", timeStyle: "short" }).format(checked)
    : null;
  const row = "flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm";

  return (
    <div className="mx-auto max-w-2xl space-y-8" data-testid="about-panel">
      <section className="space-y-3">
        <SectionTitle title={t("pwa.about.title")} />
        <dl className="space-y-2">
          <div className={row}>
            <dt className="text-zinc-600 dark:text-zinc-400">{t("pwa.about.version")}</dt>
            <dd className="font-medium" data-testid="about-version">
              {appVersion()}
            </dd>
          </div>
          <div className={row}>
            <dt className="text-zinc-600 dark:text-zinc-400">{t("pwa.about.build")}</dt>
            <dd className="font-medium">
              <bdi>{runningBuild()}</bdi>
            </dd>
          </div>
          <div className={row}>
            <dt className="text-zinc-600 dark:text-zinc-400">{t("pwa.about.worker")}</dt>
            <dd className="font-medium">{t(`pwa.about.worker.${worker}`)}</dd>
          </div>
          <div className={row}>
            <dt className="text-zinc-600 dark:text-zinc-400">{t("pwa.about.push")}</dt>
            <dd className="font-medium">{push === null ? "…" : t(push === "on" ? "pwa.about.on" : "pwa.about.off")}</dd>
          </div>
        </dl>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void check()}
            aria-disabled={busy}
            aria-busy={busy}
            className={`${primaryButton} aria-disabled:opacity-50`}
          >
            {busy ? t("pwa.about.checking") : t("pwa.about.check")}
          </button>
          <span className="text-sm text-zinc-600 dark:text-zinc-400">
            {time ? t("pwa.about.lastCheck", { time }) : t("pwa.about.never")}
          </span>
        </div>
        <StatusLine status={result} />
        <a
          href={CHANGELOG_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center text-sm font-medium text-sky-800 underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:text-sky-300"
        >
          {t("pwa.about.changelog")}
          <span className="sr-only"> {t("pwa.about.newTab")}</span>
        </a>
      </section>

      <section className="rounded-2xl bg-zinc-50 p-4 dark:bg-zinc-800/60">
        <div className="flex items-center justify-between gap-3">
          <SectionTitle
            title={t("pwa.about.install")}
            hint={
              isInstalled()
                ? t("pwa.about.installed")
                : installable
                  ? t("pwa.about.installHelp")
                  : t("pwa.about.installIos")
            }
          />
          {installable && !isInstalled() && !iosHint() && (
            <button
              type="button"
              onClick={() => install().then(() => setInstallable(canInstall()))}
              className={`${primaryButton} shrink-0`}
            >
              <DownloadIcon className="size-4" /> {t("pwa.about.installBtn")}
            </button>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <SectionTitle title={t("pwa.about.cache")} hint={t("pwa.about.passcodeNote")} />
        {cache && (
          <p className="text-sm" data-testid="about-cache">
            {t("pwa.about.cacheValue", { count: cache.rows, size: size(cache.bytes) })}
            {cache.queued > 0 && <> · {t("pwa.about.outbox", { count: cache.queued })}</>}
          </p>
        )}
        <button type="button" onClick={() => (setCleared(null), setConfirmClear(true))} className={secondary}>
          {t("pwa.about.clear")}
        </button>
        <StatusLine status={cleared} />
        {confirmClear && (
          <ConfirmDialog
            title={t("pwa.about.clearTitle")}
            message={t("pwa.about.clearConfirm")}
            confirmLabel={t("pwa.about.clear")}
            danger
            onConfirm={clear}
            onClose={() => setConfirmClear(false)}
          />
        )}
      </section>

      {push === "on" && (
        <Suspense fallback={null}>
          <PushDevices onRemoved={() => pushStatus().then(setPush, () => setPush("unsupported"))} />
        </Suspense>
      )}
    </div>
  );
}
