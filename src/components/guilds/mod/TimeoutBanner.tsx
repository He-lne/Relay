import { useEffect, useState } from "react";
import { intlLocale, useDynamicT } from "../../../i18n/core";
import { formatRemaining } from "../../../lib/guilds/modActions";

/**
 * Shown above a locked composer while the signed-in member is timed out. The sentence is a status message; the
 * countdown next to it ticks each second but is not announced, so a screen reader hears it once.
 */
export function TimeoutBanner({ until, onExpired }: { until: number; onExpired: () => void }) {
  const t = useDynamicT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n >= until) {
        clearInterval(id);
        onExpired();
      }
    }, 1000);
    return () => clearInterval(id);
  }, [until, onExpired]);
  const left = Math.max(0, until - now);
  return (
    <div className="mb-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100">
      <p role="status">{t("guild.mod.timedOut.banner", { time: new Date(until).toLocaleTimeString(intlLocale()) })}</p>
      <p className="mt-1 tabular-nums" data-testid="timeout-countdown">
        <span aria-hidden="true">{t("guild.mod.timedOut.left", { time: formatRemaining(left) })}</span>
      </p>
    </div>
  );
}
