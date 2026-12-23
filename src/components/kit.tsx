/**
 * Shared primitives for the design system. Tokens live in src/index.css (@theme): spacing is Tailwind's 4 px scale,
 * radius is rounded-lg / rounded-xl / rounded-2xl (controls / cards / sheets), elevation is --shadow-pop,
 * motion is --dur-* with --ease-out. Every interactive primitive is at least 44 px tall on touch (min-h-11).
 */
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Spinner } from "./ui";

type Tone = "primary" | "soft" | "ghost" | "danger";
const TONES: Record<Tone, string> = {
  primary: "bg-accent text-accent-ink hover:brightness-110 shadow-sm",
  soft: "bg-accent/12 text-accent-fg hover:bg-accent/20",
  ghost: "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800",
  danger: "bg-red-600 text-white hover:bg-red-700",
};

const BASE =
  "inline-flex min-h-11 select-none items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition duration-[var(--dur-fast)] ease-[var(--ease-out)] active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export function Button({
  tone = "primary",
  busy,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; busy?: boolean }) {
  return (
    <button type="button" {...rest} disabled={rest.disabled || busy} className={`${BASE} ${TONES[tone]} ${className}`}>
      {busy && <Spinner />}
      {children}
    </button>
  );
}

/** Square icon-only button. `label` is required: it is the accessible name and the tooltip. */
export function IconButton({
  label,
  tone = "ghost",
  className = "",
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & { label: string; tone?: Tone }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      {...rest}
      className={`${BASE} size-11 shrink-0 rounded-full px-0 ${TONES[tone]} ${className}`}
    >
      {children}
    </button>
  );
}

/** Count pill: unread (accent) or mention (red). Caps at 99+. */
export function Badge({ count, mention, className = "" }: { count: number; mention?: boolean; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold tabular-nums ${
        mention ? "bg-red-600 text-white" : "bg-accent text-accent-ink"
      } ${className}`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** Pulsing placeholder block; respects reduced motion (see index.css). */
export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden="true" className={`skeleton rounded-lg bg-zinc-200/80 dark:bg-zinc-800 ${className}`} />;
}

/** A list of placeholder chat rows while the first page loads. */
export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div role="status" aria-busy="true" className="space-y-1 p-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-xl p-2">
          <Skeleton className="size-11 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      {icon && (
        <div className="mb-1 flex size-14 items-center justify-center rounded-2xl bg-accent/10 text-accent-fg">
          {icon}
        </div>
      )}
      <p className="text-base font-semibold">{title}</p>
      {hint && <p className="max-w-xs text-sm text-muted">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Pill tabs (a tablist with roving selection by click; arrow keys move between tabs). */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { id: T; label: string; badge?: number }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="no-scrollbar flex gap-2 overflow-x-auto"
      onKeyDown={(e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const dir = (document.documentElement.dir === "rtl" ? -1 : 1) * (e.key === "ArrowRight" ? 1 : -1);
        const i = tabs.findIndex((x) => x.id === value);
        const next = tabs[(i + dir + tabs.length) % tabs.length]!;
        onChange(next.id);
        e.preventDefault();
      }}
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          role="tab"
          type="button"
          aria-selected={tab.id === value}
          tabIndex={tab.id === value ? 0 : -1}
          onClick={() => onChange(tab.id)}
          className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition duration-[var(--dur-fast)] ${
            tab.id === value
              ? "bg-accent text-accent-ink shadow-sm"
              : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
          }`}
        >
          {tab.label}
          {tab.badge ? <Badge count={tab.badge} className="ms-0.5" /> : null}
        </button>
      ))}
    </div>
  );
}
