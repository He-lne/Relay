import { type ReactNode } from "react";
import { ApiError } from "../../lib/api";
import { AlertIcon, Spinner } from "../ui";

export const errorMessage = (err: unknown) => (err instanceof ApiError ? err.message : "Something went wrong.");

export const card = "rounded-2xl bg-white shadow-sm ring-1 ring-zinc-900/5 dark:bg-zinc-900 dark:ring-white/5";

export function Badge({ tone, children }: { tone: "indigo" | "red" | "zinc" | "amber"; children: ReactNode }) {
  const styles = {
    indigo: "bg-accent/10 text-accent-fg ring-accent/20 dark:bg-accent/15",
    red: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-950/60 dark:text-red-300",
    zinc: "bg-zinc-100 text-zinc-600 ring-zinc-500/20 dark:bg-zinc-800 dark:text-zinc-300",
    amber: "bg-amber-50 text-amber-800 ring-amber-600/25 dark:bg-amber-950/50 dark:text-amber-300",
  }[tone];
  return (
    <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${styles}`}>{children}</span>
  );
}

// ---------- Create / edit dialog ----------

export const inputClass =
  "w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm outline-none transition " +
  "placeholder:text-zinc-400 focus:border-accent focus:ring-4 focus:ring-accent/15 " +
  "disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800";

export function CenteredSpinner() {
  return (
    <div className="flex justify-center py-16 text-zinc-400">
      <Spinner className="size-6" />
    </div>
  );
}

export function ErrorBox({ message }: { message: string }) {
  return (
    <div className="flex items-center gap-2 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">
      <AlertIcon className="size-4 shrink-0" />
      {message}
    </div>
  );
}

// ---------- Site (owner only) ----------
