import { useEffect, useMemo, useState } from "react";
import { type AuditEntry } from "../../../shared/types";
import { api } from "../../lib/api";
import { formatDateTime, formatRelative } from "../../lib/format";
import { EyeIcon, SearchIcon, ShieldIcon } from "../ui";
import { errorMessage, card, CenteredSpinner, ErrorBox } from "./adminShared";

const ACTION_LABELS: Record<string, string> = {
  "user.create": "created",
  "user.update": "updated",
  "user.delete": "deleted",
  "user.signout_all": "signed out everywhere",
  "conversation.view": "opened a conversation",
};

export function AuditLog() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    api.admin
      .audit()
      .then((r) => setEntries(r.entries))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries ?? [];
    return (entries ?? []).filter((e) =>
      [e.adminUsername, e.targetUsername, e.details, ACTION_LABELS[e.action] ?? e.action].some((s) =>
        s?.toLowerCase().includes(q),
      ),
    );
  }, [entries, query]);

  if (error) return <ErrorBox message={error} />;
  if (!entries) return <CenteredSpinner />;
  if (entries.length === 0) {
    return <p className="py-12 text-center text-sm text-zinc-500">No admin actions yet.</p>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative sm:w-80">
          <SearchIcon className="pointer-events-none absolute top-1/2 start-3 size-4 -translate-y-1/2 text-zinc-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the log"
            aria-label="Search the audit log"
            className="w-full rounded-xl border border-zinc-200 bg-white py-2.5 pe-3 ps-9 text-sm outline-none transition placeholder:text-zinc-400 focus:border-accent focus:ring-4 focus:ring-accent/15 dark:border-zinc-800 dark:bg-zinc-900"
          />
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="py-12 text-center text-sm text-zinc-500">Nothing matches.</p>
      ) : (
        <ol className={`${card} overflow-hidden`}>
          {shown.map((e) => {
            const isView = e.action === "conversation.view";
            return (
              <li
                key={e.id}
                className="flex gap-3 border-b border-zinc-100 px-4 py-3 last:border-0 md:px-5 dark:border-zinc-800"
              >
                <span
                  className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full ${isView ? "bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300" : "bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"}`}
                >
                  {isView ? <EyeIcon className="size-3.5" /> : <ShieldIcon className="size-3.5" />}
                </span>
                <div className="min-w-0 flex-1 text-sm">
                  <p>
                    <span className="font-medium">
                      <bdi>@{e.adminUsername}</bdi>
                    </span>{" "}
                    <span className="text-zinc-600 dark:text-zinc-400">{ACTION_LABELS[e.action] ?? e.action}</span>{" "}
                    {e.targetUsername && (
                      <span className="font-medium">
                        <bdi>@{e.targetUsername}</bdi>
                      </span>
                    )}
                  </p>
                  {e.details && (
                    <p className="mt-0.5 break-words text-xs text-zinc-500 dark:text-zinc-400">{e.details}</p>
                  )}
                </div>
                <time
                  className="shrink-0 text-xs text-zinc-500 tabular-nums dark:text-zinc-400"
                  title={formatDateTime(e.createdAt)}
                >
                  {formatRelative(e.createdAt)}
                </time>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

// ---------- Shared bits ----------
