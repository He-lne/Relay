import { useEffect } from "react";
import { useDynamicT } from "../../i18n/core";
import { loadPwaStrings } from "../../i18n/pwaStrings";
import { useBrowserOnline } from "../../lib/offline/useOnline";

/** Shown while the browser has no connection: saved messages are read-only, new ones wait in the outbox. */
export function OfflineBanner() {
  const t = useDynamicT();
  const online = useBrowserOnline();
  useEffect(() => void loadPwaStrings(), []);
  if (online) return null;
  return (
    <p
      role="status"
      data-testid="offline-banner"
      className="mx-2 mt-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
    >
      {t("pwa.offline.banner")}
    </p>
  );
}

/** The "Not sent yet" line under a queued message, with Retry and Delete (or the refusal for a failed one). */
export function PendingStatus({
  state,
  onRetry,
  onDelete,
}: {
  state: "queued" | "failed";
  onRetry: () => void;
  onDelete: () => void;
}) {
  const t = useDynamicT();
  const btn =
    "min-h-11 rounded-lg px-3 text-xs font-semibold hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:hover:bg-zinc-800";
  return (
    <div
      data-pending={state}
      className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-zinc-600 dark:text-zinc-400"
    >
      <span role="status" className={state === "failed" ? "font-medium text-red-700 dark:text-red-300" : ""}>
        {t(state === "failed" ? "pwa.outbox.failed" : "pwa.outbox.notSent")}
      </span>
      <button type="button" onClick={onRetry} aria-label={t("pwa.outbox.retryLabel")} className={btn}>
        {t("pwa.outbox.retry")}
      </button>
      <button
        type="button"
        onClick={onDelete}
        aria-label={t("pwa.outbox.deleteLabel")}
        className={btn + " text-red-700 dark:text-red-300"}
      >
        {t("pwa.outbox.delete")}
      </button>
    </div>
  );
}
