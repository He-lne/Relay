import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { CheckIcon, CopyIcon, DownloadIcon, KeyIcon } from "./ui";

const btn =
  "flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-zinc-200 px-4 text-sm font-medium transition hover:bg-zinc-100 focus-visible:ring-4 focus-visible:ring-accent/30 focus-visible:outline-none dark:border-zinc-800 dark:hover:bg-zinc-800";

/**
 * Shown once, right after sign-up. The key never touches the clipboard or a file unless the person presses Copy or
 * Download; nothing here is stored. Continuing needs the "I saved it" box, so it cannot be skipped by accident.
 */
export function RecoveryKeyStep({ recoveryKey, onDone }: { recoveryKey: string; onDone: () => void }) {
  const t = useT();
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(recoveryKey);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard blocked: the key is selectable on screen.
    }
  }

  function download() {
    const text = `${t("auth.recovery.fileTitle")}\n\n${recoveryKey}\n\n${t("auth.recovery.fileNote")}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "relay-recovery-key.txt";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const groups = recoveryKey.split("-");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <main className="flex min-h-full items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm space-y-5">
        <div className="flex flex-col items-center text-center">
          <span className="flex size-14 items-center justify-center rounded-2xl bg-accent/10 text-accent-fg">
            <KeyIcon className="size-7" />
          </span>
          <h1 ref={heading} tabIndex={-1} className="mt-4 text-2xl font-semibold tracking-tight outline-none">
            {t("auth.recovery.title")}
          </h1>
          <p className="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400">{t("auth.recovery.intro")}</p>
        </div>

        <div
          dir="ltr"
          role="group"
          aria-label={t("auth.recovery.keyLabel")}
          className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-2xl bg-zinc-100 p-4 text-center font-mono text-base tracking-wider select-all dark:bg-zinc-900"
        >
          {groups.map((g, i) => (
            <span key={i}>{g}</span>
          ))}
        </div>

        <div className="flex gap-2">
          <button type="button" onClick={copy} className={btn}>
            {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
            <span aria-live="polite">{copied ? t("auth.recovery.copied") : t("auth.recovery.copy")}</span>
          </button>
          <button type="button" onClick={download} className={btn}>
            <DownloadIcon className="size-4" /> {t("auth.recovery.download")}
          </button>
        </div>

        <p className="text-xs text-zinc-500 dark:text-zinc-400">{t("auth.recovery.tip")}</p>

        <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={saved}
            onChange={(e) => setSaved(e.target.checked)}
            className="mt-0.5 size-5 shrink-0 accent-accent"
          />
          <span>{t("auth.recovery.saved")}</span>
        </label>

        <button
          type="button"
          disabled={!saved}
          onClick={onDone}
          className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink shadow-sm transition hover:opacity-90 focus-visible:ring-4 focus-visible:ring-accent/30 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t("auth.recovery.continue")}
        </button>
      </div>
    </main>
  );
}
