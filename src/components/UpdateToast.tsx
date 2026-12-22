import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useDynamicT } from "../i18n";
import { applyUpdate, subscribeUpdate, updateSnapshot } from "../lib/swUpdate";

const btn =
  "flex min-h-11 min-w-11 items-center justify-center rounded-xl px-4 text-sm font-semibold transition hover:opacity-90";

/**
 * New version ready: a toast (in the host's bottom stack); after 7 ignored days a banner; when the server sets minBuild,
 * a screen that blocks the app. While a call is running the blocking screen is not shown (it would cover the hang-up
 * button): a plain banner says the update waits for the call to end.
 */
export function UpdateToast() {
  const t = useDynamicT();
  const s = useSyncExternalStore(subscribeUpdate, updateSnapshot);
  const [later, setLater] = useState(false);

  if (s.status === "required" && !s.deferred) return <RequiredScreen />;
  const banner = s.escalated || s.status === "required";
  if (s.status === "idle" || (later && !banner)) return null;

  const text = s.deferred ? t("pwa.update.deferred") : s.escalated ? t("pwa.update.old") : t("pwa.update.ready");
  return (
    <div
      role="status"
      data-testid="update-toast"
      className={`fade-in pointer-events-auto flex items-center gap-3 rounded-2xl p-3 text-sm shadow-lg ${
        banner
          ? "fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-[60] mx-auto max-w-2xl bg-amber-100 text-amber-950 dark:bg-amber-900 dark:text-amber-50"
          : "w-full bg-zinc-900 text-white dark:bg-white dark:text-zinc-900"
      }`}
    >
      <span className="min-w-0 flex-1 px-1">{text}</span>
      {!s.deferred && (
        <button onClick={applyUpdate} className={`${btn} bg-accent text-accent-ink`}>
          {t("pwa.update.action")}
        </button>
      )}
      {!banner && !s.deferred && (
        <button onClick={() => setLater(true)} className={`${btn} bg-transparent opacity-80`}>
          {t("pwa.update.later")}
        </button>
      )}
    </div>
  );
}

function RequiredScreen() {
  const t = useDynamicT();
  const s = useSyncExternalStore(subscribeUpdate, updateSnapshot);
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = document.getElementById("root");
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    root?.setAttribute("inert", "");
    (button.current ?? dialog.current)?.focus();
    return () => {
      root?.removeAttribute("inert");
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  // Portaled to <body> so the app root can be made inert underneath without disabling this screen.
  return createPortal(
    <div
      ref={dialog}
      tabIndex={-1}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="pwa-required-title"
      aria-describedby="pwa-required-body"
      data-testid="update-required"
      className="fixed inset-0 z-[200] flex flex-col items-center justify-center bg-white px-6 text-center outline-none dark:bg-zinc-950"
    >
      <h2 id="pwa-required-title" className="text-xl font-bold text-zinc-900 dark:text-white">
        {t("pwa.update.requiredTitle")}
      </h2>
      <p id="pwa-required-body" className="mt-2 max-w-sm text-sm text-zinc-600 dark:text-zinc-300">
        {s.deferred ? t("pwa.update.deferred") : t("pwa.update.requiredBody")}
      </p>
      {!s.deferred && (
        <button ref={button} onClick={applyUpdate} className={`${btn} mt-6 bg-accent px-6 text-accent-ink`}>
          {t("pwa.update.requiredAction")}
        </button>
      )}
    </div>,
    document.body,
  );
}
