import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { loadSafetyNumber } from "../lib/safety";
import { clearVerified, markVerified, verifyState, type VerifyState } from "../lib/verified";
import { Sheet } from "./Dialogs";
import { CheckIcon, CopyIcon, KeyIcon, Spinner } from "./ui";

/** Compare-the-numbers dialog for one contact. "Verified" is remembered on this device only and resets if their keys change. */
export function SafetyNumberDialog({
  username,
  name,
  onClose,
}: {
  username: string;
  name: string;
  onClose: () => void;
}) {
  const t = useT();
  const [number, setNumber] = useState<string | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [state, setState] = useState<VerifyState>("unverified");
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    let live = true;
    loadSafetyNumber(username)
      .then((n) => {
        if (!live) return;
        setNumber(n);
        if (n) setState(verifyState(username, n));
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [username]);

  async function copy() {
    if (!number) return;
    try {
      await navigator.clipboard.writeText(number);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard blocked: the digits are on screen.
    }
  }

  function toggle() {
    if (!number) return;
    if (state === "verified") {
      clearVerified(username);
      setState("unverified");
    } else {
      markVerified(username, number);
      setState("verified");
    }
  }

  const groups = number?.split(" ") ?? [];
  return (
    <Sheet title={t("safety.title")} onClose={onClose}>
      <div className="space-y-4 pt-1">
        <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("safety.intro", { name })}</p>

        {failed || number === null ? (
          <p
            role="alert"
            className="rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300"
          >
            {failed ? t("safety.error") : t("safety.noOwn")}
          </p>
        ) : number === undefined ? (
          <p role="status" className="flex items-center gap-2 text-sm text-zinc-500">
            <Spinner /> {t("safety.loading")}
          </p>
        ) : (
          <>
            {state === "changed" && (
              <p
                role="alert"
                className="rounded-xl bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
              >
                {t("safety.changed", { name })}
              </p>
            )}
            <div
              dir="ltr"
              role="group"
              aria-label={t("safety.number")}
              className="grid grid-cols-3 gap-x-4 gap-y-2 rounded-2xl bg-zinc-100 p-4 text-center font-mono text-lg tracking-wider select-all sm:grid-cols-4 dark:bg-zinc-900"
            >
              {groups.map((g, i) => (
                <span key={i}>{g}</span>
              ))}
            </div>
            <p
              className={`flex items-center gap-2 text-sm font-medium ${state === "verified" ? "text-emerald-700 dark:text-emerald-400" : "text-zinc-500 dark:text-zinc-400"}`}
            >
              {state === "verified" ? <CheckIcon className="size-4" /> : <KeyIcon className="size-4" />}
              {state === "verified" ? t("safety.verified") : t("safety.notVerified")}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={copy}
                className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-zinc-200 px-4 text-sm font-medium hover:bg-zinc-100 focus-visible:ring-4 focus-visible:ring-accent/30 focus-visible:outline-none dark:border-zinc-800 dark:hover:bg-zinc-800"
              >
                {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
                <span aria-live="polite">{copied ? t("safety.copied") : t("safety.copy")}</span>
              </button>
              <button
                type="button"
                onClick={toggle}
                aria-pressed={state === "verified"}
                className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-ink shadow-sm hover:opacity-90 focus-visible:ring-4 focus-visible:ring-accent/30 focus-visible:outline-none"
              >
                {state === "verified" ? t("safety.unverify") : t("safety.verify")}
              </button>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}
