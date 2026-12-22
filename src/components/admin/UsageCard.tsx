import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { card } from "./adminShared";

interface Usage {
  budget: Record<string, number>;
  today: Record<string, number | string>;
  levels: Record<string, string>;
}

const ROWS: [key: string, label: string][] = [
  ["messages", "Messages"],
  ["r2Puts", "Media writes"],
  ["uploadBytes", "Upload bytes"],
  ["voiceKb", "Voice egress (kB)"],
  ["pushSent", "Push sent"],
  ["pushDropped", "Push dropped"],
  ["pushDead", "Push devices removed"],
];

/** Today's use against the free-plan daily limits (and the web-push counters, which have no limit of their own). */
export function UsageCard() {
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    api.admin.usage().then(
      (r) => setUsage(r.usage as Usage),
      () => setUsage(null),
    );
  }, []);
  if (!usage) return null;
  return (
    <div className={`${card} p-4 md:p-5`}>
      <h2 className="text-sm font-semibold">Today's use of the free plan</h2>
      <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
        {ROWS.map(([key, label]) => {
          const used = Number(usage.today[key] ?? 0);
          const limit = usage.budget[key];
          const level = usage.levels[key];
          return (
            <div key={key} className="flex items-baseline justify-between gap-3">
              <dt className="text-zinc-600 dark:text-zinc-400">{label}</dt>
              <dd className="tabular-nums">
                {used.toLocaleString()}
                {limit ? ` / ${limit.toLocaleString()}` : ""}
                {level && level !== "ok" && (
                  <span className="ms-1.5 font-medium text-amber-700 dark:text-amber-400">{level}</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
