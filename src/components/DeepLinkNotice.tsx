import { useEffect, useRef, useState } from "react";
import { useDynamicT } from "../i18n/core";
import { DEEPLINK_MISSING, takeMissingDeepLink } from "../lib/deepLink";

/** Says so when a notification tap led to a chat that is gone or that I am not in, and moves focus to its button. */
export function DeepLinkNotice() {
  const t = useDynamicT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const check = () => {
      if (!takeMissingDeepLink()) return;
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen(true);
    };
    check(); // a tap that was handled before this chunk arrived
    window.addEventListener(DEEPLINK_MISSING, check);
    return () => window.removeEventListener(DEEPLINK_MISSING, check);
  }, []);
  useEffect(() => {
    if (open) button.current?.focus();
  }, [open]);

  if (!open) return null;
  const close = () => {
    setOpen(false);
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  };
  return (
    <div
      role="alert"
      data-testid="deeplink-missing"
      onKeyDown={(e) => e.key === "Escape" && close()}
      className="fade-in pointer-events-auto flex w-full items-center gap-3 rounded-2xl bg-white p-3 text-sm shadow-lg ring-1 ring-zinc-200 dark:bg-zinc-800 dark:ring-zinc-700"
    >
      <p className="min-w-0 flex-1">{t("pwa.notice.missing")}</p>
      <button
        ref={button}
        type="button"
        onClick={close}
        className="flex min-h-11 min-w-11 items-center justify-center rounded-xl px-4 text-sm font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-700"
      >
        {t("pwa.notice.dismiss")}
      </button>
    </div>
  );
}
