import { useCallback, useEffect, useState } from "react";
import { type AdminStats } from "../../../shared/types";
import { api } from "../../lib/api";
import { Avatar, EyeIcon, LockIcon } from "../ui";
import { errorMessage, card, CenteredSpinner, ErrorBox } from "./adminShared";
import { UsageCard } from "./UsageCard";

export function Overview({ onOpenUsers }: { onOpenUsers: () => void }) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.admin
      .stats()
      .then((r) => {
        setStats(r.stats);
        setError(null);
      })
      .catch((e) => setError(errorMessage(e)));
  }, []);

  // Live-ish: refresh every 30 s while the tab is open.
  useEffect(() => {
    load();
    const t = window.setInterval(load, 30_000);
    return () => window.clearInterval(t);
  }, [load]);

  if (error && !stats) return <ErrorBox message={error} />;
  if (!stats) return <CenteredSpinner />;

  const cards: { label: string; value: number; hint?: string; live?: boolean }[] = [
    {
      label: "Online now",
      value: stats.onlineNow,
      hint: `of ${stats.users - stats.suspended} active accounts`,
      live: true,
    },
    { label: "Messages", value: stats.messages, hint: `${stats.messages24h.toLocaleString()} in the last 24h` },
    { label: "Users", value: stats.users, hint: `${stats.newUsers7d} new this week` },
    {
      label: "Conversations",
      value: stats.rooms,
      hint: stats.pendingRequests ? `${stats.pendingRequests} pending requests` : "No pending requests",
    },
    { label: "Active sessions", value: stats.activeSessions, hint: "Signed-in devices" },
    {
      label: "Admins",
      value: stats.admins,
      hint: stats.suspended ? `${stats.suspended} suspended users` : "No suspended users",
    },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {cards.map((c) => (
          <div key={c.label} className={`${card} p-4 md:p-5`}>
            <p className="flex items-center gap-1.5 text-sm text-muted">
              {c.live && <span className="record-pulse size-2 rounded-full bg-emerald-500" aria-hidden />}
              {c.label}
            </p>
            <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums md:text-3xl">
              {c.value.toLocaleString()}
            </p>
            {c.hint && <p className="mt-1 text-xs text-muted">{c.hint}</p>}
          </div>
        ))}
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <ActivityChart daily={stats.daily} />
        <div className={`${card} p-4 md:p-5`}>
          <h2 className="text-sm font-semibold">Most active this week</h2>
          {stats.topSenders.length === 0 ? (
            <p className="mt-6 text-center text-sm text-zinc-500">No messages this week.</p>
          ) : (
            <ol className="mt-3 space-y-2.5">
              {stats.topSenders.map((u, i) => {
                const max = stats.topSenders[0].messages;
                return (
                  <li key={u.id} className="flex items-center gap-3">
                    <span className="w-4 text-end text-xs text-muted tabular-nums">{i + 1}</span>
                    <Avatar name={u.displayName} seed={u.id} user={u} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-sm font-medium">{u.displayName}</span>
                        <span className="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                          {u.messages.toLocaleString()}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                        <div
                          className="h-full rounded-full bg-accent"
                          style={{ width: `${Math.max(4, (u.messages / max) * 100)}%` }}
                        />
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          <button
            onClick={onOpenUsers}
            className="-mx-2 mt-3 rounded-lg px-2 py-2 text-sm font-medium text-accent-fg hover:bg-accent/10"
          >
            Manage users →
          </button>
        </div>
      </div>

      <UsageCard />

      <div className="flex gap-3 rounded-2xl bg-accent/10 p-4 text-sm text-accent-fg ring-1 ring-accent/20 dark:bg-accent/15">
        {stats.owners > 0 ? (
          <EyeIcon className="mt-0.5 size-5 shrink-0" />
        ) : (
          <LockIcon className="mt-0.5 size-5 shrink-0" />
        )}
        <div>
          {stats.owners > 0 ? (
            <>
              <p className="font-medium">Admins can't read messages. The owner account can.</p>
              <p className="mt-0.5 text-accent-fg/80">
                Regular admins manage accounts only. The single owner account can review conversations (never view-once
                media), and every conversation it opens is written to the audit log.
              </p>
            </>
          ) : (
            <>
              <p className="font-medium">Messages are private, even from admins.</p>
              <p className="mt-0.5 text-accent-fg/80">
                Admins can manage accounts, but there is no way to read anyone's conversations from here. Every admin
                action is recorded in the audit log.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Messages per day, last 14 days. One series, so no legend; hover any bar for details. */
function ActivityChart({ daily }: { daily: AdminStats["daily"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...daily.map((d) => d.messages));
  // A rounded "nice" top for the scale, so the gridline label is readable.
  const step = 10 ** Math.floor(Math.log10(max));
  const top = Math.ceil(max / step) * step;
  const total = daily.reduce((n, d) => n + d.messages, 0);
  const label = (day: string) =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  const active = hover !== null ? daily[hover] : null;

  return (
    <figure className={`${card} p-4 md:p-5`}>
      <figcaption className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-semibold">Messages per day</span>
        <span className="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
          {active ? (
            <>
              <span className="font-medium text-zinc-900 dark:text-zinc-100">{label(active.day)}</span> ·{" "}
              {active.messages.toLocaleString()} messages · {active.signups} sign-ups
            </>
          ) : (
            `${total.toLocaleString()} in 14 days`
          )}
        </span>
      </figcaption>
      <div className="relative mt-7 h-44" onMouseLeave={() => setHover(null)}>
        {/* recessive gridlines */}
        {[1, 0.5, 0].map((f) => (
          <div key={f} className="absolute inset-x-0 flex items-center gap-2" style={{ bottom: `${f * 100}%` }}>
            <span className="w-7 -translate-y-1/2 text-end text-[10px] text-muted tabular-nums">
              {Math.round(top * f).toLocaleString()}
            </span>
            <span
              className={`h-px flex-1 ${f === 0 ? "bg-zinc-300 dark:bg-zinc-700" : "bg-zinc-100 dark:bg-zinc-800"}`}
            />
          </div>
        ))}
        <div
          className="absolute inset-y-0 end-0 start-9 flex items-end gap-0.5"
          role="img"
          aria-label={`Messages per day for the last 14 days, ${total} in total`}
        >
          {daily.map((d, i) => (
            <button
              key={d.day}
              type="button"
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              aria-label={`${label(d.day)}: ${d.messages} messages, ${d.signups} sign-ups`}
              className="group flex h-full flex-1 items-end outline-none"
            >
              <span
                className={`block w-full rounded-t-[4px] transition-colors ${
                  hover === null || hover === i ? "bg-accent" : "bg-accent/35"
                } group-focus-visible:ring-2 group-focus-visible:ring-accent/40`}
                style={{ height: d.messages ? `${Math.max(2, (d.messages / top) * 100)}%` : "0" }}
              />
            </button>
          ))}
        </div>
      </div>
      <div className="mt-1.5 ms-9 flex justify-between text-[10px] text-muted">
        <span>{label(daily[0].day)}</span>
        <span>{label(daily[daily.length - 1].day)}</span>
      </div>
      <table className="sr-only">
        <caption>Messages and sign-ups per day</caption>
        <thead>
          <tr>
            <th>Day</th>
            <th>Messages</th>
            <th>Sign-ups</th>
          </tr>
        </thead>
        <tbody>
          {daily.map((d) => (
            <tr key={d.day}>
              <td>{d.day}</td>
              <td>{d.messages}</td>
              <td>{d.signups}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

// ---------- Users ----------
