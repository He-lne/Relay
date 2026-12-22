import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDynamicT } from "../../i18n/core";
import { loadPwaStrings } from "../../i18n/pwaStrings";
import { useBrowserOnline } from "../../lib/offline/useOnline";

/** The one polite live region for offline news: "back online", "message deleted", "trying again". */
let said = "";
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
function announce(text: string) {
  said = text;
  listeners.forEach((l) => l());
  // Cleared after a moment so the same sentence can be announced again later.
  setTimeout(() => {
    if (said === text) {
      said = "";
      listeners.forEach((l) => l());
    }
  }, 4000);
}

const focusComposer = () => document.querySelector<HTMLElement>("[data-composer]")?.focus();

function useOfflineNews() {
  const t = useDynamicT();
  const online = useBrowserOnline();
  const news = useSyncExternalStore(subscribe, () => said);
  const wasOffline = useRef(!online);
  useEffect(() => void loadPwaStrings(), []);
  useEffect(() => {
    if (online && wasOffline.current) announce(t("pwa.offline.back"));
    wasOffline.current = !online;
  }, [online, t]);
  return { t, online, news };
}

/** A small "You're offline" pill for views without a banner (direct messages, groups). Same live region rules. */
export function OfflineCue() {
  const { t, online, news } = useOfflineNews();
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="offline-cue"
      className="pointer-events-none fixed inset-x-3 top-[max(0.5rem,env(safe-area-inset-top))] z-40 mx-auto flex max-w-md justify-center"
    >
      {!online && (
        <span className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-950 shadow dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
          {t("pwa.offline.short")}
        </span>
      )}
      {news && <span className="sr-only">{news}</span>}
    </div>
  );
}

/**
 * Shown while the browser has no connection: saved messages are read-only, new ones wait in the outbox. The region is
 * always mounted (a live region has to exist before its text changes) and also carries the "back online" news.
 */
export function OfflineBanner() {
  const { t, online, news } = useOfflineNews();
  return (
    <div role="status" aria-live="polite" data-testid="offline-region">
      {!online && (
        <p
          data-testid="offline-banner"
          className="mx-2 mt-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
        >
          {t("pwa.offline.banner")}
        </p>
      )}
      {news && <p className="sr-only">{news}</p>}
    </div>
  );
}

const btn =
  "min-h-11 min-w-11 rounded-lg px-3 text-xs font-semibold hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:hover:bg-zinc-800";

/**
 * The "Not sent yet" line under a queued message, with Retry and Delete (or the refusal for a failed one). Delete asks
 * first, because an unsent message cannot be brought back. Focus never falls to the page: it stays on the nearest
 * button, or goes to the composer when the row disappears.
 */
export function PendingStatus({
  state,
  onRetry,
  onDelete,
}: {
  state: "queued" | "failed";
  onRetry: () => void | Promise<void>;
  onDelete: () => void | Promise<void>;
}) {
  const t = useDynamicT();
  const [confirming, setConfirming] = useState(false);
  const retry = useRef<HTMLButtonElement>(null);
  const del = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) keep.current?.focus();
  }, [confirming]);

  async function doRetry() {
    announce(t("pwa.outbox.retrying"));
    await onRetry();
    if (!retry.current?.isConnected) focusComposer();
  }
  async function doDelete() {
    setConfirming(false);
    announce(t("pwa.outbox.deleted"));
    await onDelete();
    focusComposer();
  }

  return (
    <div
      data-pending={state}
      className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-zinc-600 dark:text-zinc-400"
    >
      <span className={state === "failed" ? "font-medium text-red-700 dark:text-red-300" : ""}>
        {t(state === "failed" ? "pwa.outbox.failed" : "pwa.outbox.notSent")}
      </span>
      {confirming ? (
        <>
          <span className="font-medium">{t("pwa.outbox.deleteConfirm")}</span>
          <button
            type="button"
            onClick={() => void doDelete()}
            data-testid="outbox-delete-confirm"
            className={btn + " text-red-700 dark:text-red-300"}
          >
            {t("pwa.outbox.delete")}
          </button>
          <button
            ref={keep}
            type="button"
            onClick={() => {
              setConfirming(false);
              requestAnimationFrame(() => del.current?.focus());
            }}
            className={btn}
          >
            {t("pwa.outbox.keep")}
          </button>
        </>
      ) : (
        <>
          <button
            ref={retry}
            type="button"
            onClick={() => void doRetry()}
            aria-label={t("pwa.outbox.retryLabel")}
            className={btn}
          >
            {t("pwa.outbox.retry")}
          </button>
          <button
            ref={del}
            type="button"
            onClick={() => setConfirming(true)}
            aria-label={t("pwa.outbox.deleteLabel")}
            className={btn + " text-red-700 dark:text-red-300"}
          >
            {t("pwa.outbox.delete")}
          </button>
        </>
      )}
    </div>
  );
}
