import { useCallback, useState } from "react";
import { useDynamicT } from "../../../i18n/core";
import { errorText } from "../dialogs";

export const field =
  "min-h-11 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/15 dark:border-zinc-700 dark:bg-zinc-800";
export const btnPrimary =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-ink transition hover:opacity-90 disabled:opacity-50";
export const btnPlain =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-zinc-100 px-4 text-sm font-medium text-zinc-800 transition hover:bg-zinc-200 disabled:opacity-50 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700";
export const btnDanger =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-red-700 px-4 text-sm font-semibold text-white transition hover:bg-red-600 disabled:opacity-50";
export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500";

/** Runs an async action with busy and error state; errors show the server's own message when it sent one. */
export function useRun(errorKey?: (e: unknown) => string | null) {
  const t = useDynamicT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (fn: () => Promise<unknown>): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        return true;
      } catch (e) {
        const key = errorKey?.(e);
        setError(key ? t(key) : errorText(e, t("guild.mod.error")));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [t, errorKey],
  );
  return { busy, error, run };
}

/** A plain, labelled text field with a live character counter. */
export function ReasonField({
  id,
  label,
  value,
  onChange,
  max,
  help,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  max: number;
  help?: string;
}) {
  return (
    <div className="mt-4">
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        value={value}
        maxLength={max}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={help ? `${id}-help` : undefined}
        className={field}
      />
      <p id={`${id}-help`} className="mt-1 flex justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-300">
        <span>{help}</span>
        <span className="tabular-nums">
          {[...value].length}/{max}
        </span>
      </p>
    </div>
  );
}

export function Alert({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">
      {message}
    </p>
  );
}
