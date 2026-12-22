import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useDynamicT } from "../i18n";
import { applyUpdate, subscribeUpdate, updateSnapshot } from "../lib/swUpdate";

const btn =
  "flex min-h-11 min-w-11 items-center justify-center rounded-xl px-4 text-sm font-semibold transition hover:opacity-90";

/** New version ready: a toast; after 7 ignored days a banner; when the server sets minBuild, a screen that blocks the app. */
export function UpdateToast() {
  const t = useDynamicT();
  const s = useSyncExternalStore(subscribeUpdate, updateSnapshot);
  const [later, setLater] = useState(false);

  if (s.status === "required") return <RequiredScreen />;
  if (s.status !== "ready" || (later && !s.escalated)) return null;

  const text = s.deferred ? t("pwa.update.deferred") : s.escalated ? t("pwa.update.old") : t("pwa.update.ready");
  return (
    <div
      role="status"
      data-testid="update-toast"
      className={`fade-in fixed z-[60] flex items-center gap-3 rounded-2xl p-3 text-sm shadow-lg ${
        s.escalated
          ? "inset-x-3 top-3 bg-amber-100 text-amber-950 dark:bg-amber-900 dark:text-amber-50"
          : "start-1/2 bottom-6 max-w-[92%] -translate-x-1/2 bg-zinc-900 text-white rtl:translate-x-1/2 dark:bg-white dark:text-zinc-900"
      }`}
    >
      <span className="min-w-0 flex-1 px-1">{text}</span>
      {!s.deferred && (
        <button onClick={applyUpdate} className={`${btn} bg-accent text-accent-ink`}>
          {t("pwa.update.action")}
        </button>
      )}
      {!s.escalated && !s.deferred && (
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
  useEffect(() => {
    const root = document.getElementById("root");
    root?.setAttribute("inert", "");
    button.current?.focus();
    return () => root?.removeAttribute("inert");
  }, []);
  // Portaled to <body> so the app root can be made inert underneath without disabling this screen.
  return createPortal(
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="pwa-required-title"
      aria-describedby="pwa-required-body"
      data-testid="update-required"
      className="fixed inset-0 z-[200] flex flex-col items-center justify-center bg-white px-6 text-center dark:bg-zinc-950"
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
