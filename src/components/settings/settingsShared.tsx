import { useRef, useState } from "react";
import { type Me, type Settings } from "../../../shared/types";
import { api, ApiError } from "../../lib/api";
import { AlertIcon, CheckIcon } from "../ui";

export const inputClass =
  "w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm outline-none transition " +
  "placeholder:text-zinc-400 focus:border-accent focus:ring-4 focus:ring-accent/15 " +
  "dark:border-zinc-700 dark:bg-zinc-800";

export const primaryButton =
  "flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink " +
  "shadow-sm transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";

export type Status = { kind: "error" | "success"; text: string } | null;

export const errText = (e: unknown) =>
  e instanceof ApiError ? e.message : e instanceof Error ? e.message : "Something went wrong.";

export function useSettingSaver(me: Me, onMeUpdated: (me: Me) => void) {
  const [error, setError] = useState<string | null>(null);
  const meRef = useRef(me);
  meRef.current = me;
  async function save(patch: Partial<Settings>) {
    const previous = meRef.current;
    // Apply instantly, then confirm with the server.
    onMeUpdated({ ...previous, settings: { ...previous.settings, ...patch } });
    setError(null);
    try {
      const { user } = await api.account.update({ settings: patch });
      onMeUpdated(user);
    } catch (err) {
      onMeUpdated(previous);
      setError(errText(err));
    }
  }
  return { save, error };
}

/** For sliders: shows the change live, saves once you let go. */
export function useLiveSetting<K extends keyof Settings>(
  me: Me,
  onMeUpdated: (me: Me) => void,
  key: K,
  save: (p: Partial<Settings>) => void,
) {
  const timer = useRef<number | undefined>(undefined);
  return (value: Settings[K]) => {
    onMeUpdated({ ...me, settings: { ...me.settings, [key]: value } });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => save({ [key]: value } as Partial<Settings>), 400);
  };
}

// ---------- Appearance ----------

export function SectionTitle({ title, hint }: { title: string; hint?: string }) {
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      {hint && <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{hint}</p>}
    </div>
  );
}

export function Slider({
  label,
  hint,
  value,
  min,
  max,
  step = 1,
  unit,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-sm text-accent-fg tabular-nums">
          {value}
          {unit}
        </span>
      </span>
      {hint && <span className="block text-xs text-zinc-500 dark:text-zinc-400">{hint}</span>}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-2 w-full accent-[var(--accent)]"
        aria-valuetext={`${value}${unit}`}
      />
    </label>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onPick: (v: T) => void;
}) {
  return (
    <div>
      <p className="mb-2 text-sm font-medium">{label}</p>
      <div
        className="grid gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800"
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
        role="radiogroup"
        aria-label={label}
      >
        {options.map(([v, l]) => (
          <button
            key={v}
            role="radio"
            aria-checked={value === v}
            onClick={() => onPick(v)}
            className={`truncate rounded-lg px-2 py-1.5 text-sm font-medium transition ${
              value === v
                ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-600 dark:text-white"
                : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
            }`}
          >
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ToggleRow({
  title,
  description,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}) {
  // The whole row is the label, so tapping the text toggles it too (big, easy target on phones).
  return (
    <label
      className={`-mx-2 flex items-start justify-between gap-4 rounded-xl px-2 py-1.5 ${disabled ? "" : "cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800/50"}`}
    >
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{description}</p>
      </div>
      <button
        role="switch"
        aria-checked={checked}
        aria-label={title}
        onClick={onChange}
        disabled={disabled}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors before:absolute before:-inset-y-3 before:inset-x-0 before:content-[""] disabled:opacity-40 ${checked ? "bg-accent" : "bg-zinc-300 dark:bg-zinc-700"}`}
      >
        <span
          className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-5" : ""}`}
        />
      </button>
    </label>
  );
}

export function StatusLine({ status }: { status: Status }) {
  if (!status) return null;
  const ok = status.kind === "success";
  return (
    <div
      role={ok ? "status" : "alert"}
      className={`flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-sm ${
        ok
          ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
          : "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300"
      }`}
    >
      {ok ? <CheckIcon className="mt-0.5 size-4 shrink-0" /> : <AlertIcon className="mt-0.5 size-4 shrink-0" />}
      {status.text}
    </div>
  );
}
