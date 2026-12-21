const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** The visual track and thumb. RTL-safe: the thumb starts at the inline start and slides toward the end. */
export function SwitchTrack({
  checked,
  size = "md",
  onClass = "bg-accent",
  offClass = "bg-zinc-300 dark:bg-zinc-700",
}: {
  checked: boolean;
  size?: "sm" | "md";
  onClass?: string;
  offClass?: string;
}) {
  const sm = size === "sm";
  const shift = sm ? "ltr:translate-x-4 rtl:-translate-x-4" : "ltr:translate-x-5 rtl:-translate-x-5";
  return (
    <span
      aria-hidden="true"
      className={`relative shrink-0 rounded-full transition-colors ${sm ? "h-5 w-9" : "h-6 w-11"} ${checked ? onClass : offClass}`}
    >
      <span
        className={`absolute start-0.5 top-0.5 rounded-full bg-white shadow transition-transform ${sm ? "size-4" : "size-5"} ${checked ? shift : ""}`}
      />
    </span>
  );
}

export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  /** Accessible name when there is no visible label element. */
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  onClass?: string;
  offClass?: string;
}

/** A switch with a 44px hit area (role=switch, aria-checked). */
export function Switch({
  checked,
  onChange,
  disabled,
  label,
  labelledBy,
  describedBy,
  onClass,
  offClass,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`flex h-11 w-14 shrink-0 items-center justify-center rounded-full disabled:opacity-40 ${focusRing}`}
    >
      <SwitchTrack checked={checked} onClass={onClass} offClass={offClass} />
    </button>
  );
}
