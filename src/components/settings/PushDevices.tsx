import { useCallback, useEffect, useId, useRef, useState } from "react";
import { intlLocale, useDynamicT } from "../../i18n/core";
import { loadPwaStrings } from "../../i18n/pwaStrings";
import { listDevices, removeDevice, type PushDevice } from "../../lib/pwaPush";
import { StatusLine } from "./settingsShared";

/** Which push service a subscription uses, from its hostname, as a name a person can read. */
const serviceKey = (host: string) =>
  host.endsWith("googleapis.com")
    ? "google"
    : host.endsWith("mozilla.com")
      ? "mozilla"
      : host.endsWith("windows.com")
        ? "windows"
        : host.endsWith("apple.com")
          ? "apple"
          : "other";

/**
 * The devices that receive push for this account, with a remove button each (this device is marked). `onRemoved` lets
 * the parent refresh its own push state (removing this very device turns push off here).
 */
export function PushDevices({ refreshKey = 0, onRemoved }: { refreshKey?: number; onRemoved?: () => void }) {
  const t = useDynamicT();
  const [state, setState] = useState<{ devices: PushDevice[]; thisId: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const heading = useRef<HTMLDivElement>(null);
  const uid = useId();

  const load = useCallback(() => {
    listDevices().then(
      (r) => {
        setState(r);
        setError(null);
      },
      () => setError(t("pwa.devices.failed")),
    );
  }, [t]);
  useEffect(() => {
    void loadPwaStrings();
  }, []);
  useEffect(load, [load, refreshKey]);

  async function remove(id: string) {
    setBusy(id);
    setSaid("");
    try {
      await removeDevice(id);
      const r = await listDevices();
      setState(r);
      setError(null);
      setSaid(t("pwa.devices.removed"));
      onRemoved?.();
      // The removed row (and the button that had focus) is gone: focus goes to the section heading.
      requestAnimationFrame(() => heading.current?.focus());
    } catch {
      setError(t("pwa.devices.failed"));
    } finally {
      setBusy(null);
    }
  }

  const date = (ms: number) => new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium" }).format(ms);

  return (
    <section aria-labelledby={uid + "-t"} className="space-y-2" data-testid="push-devices">
      <div ref={heading} tabIndex={-1} className="outline-none">
        <h3 id={uid + "-t"} className="text-sm font-semibold">
          {t("pwa.devices.title")}
        </h3>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{t("pwa.devices.hint")}</p>
      </div>
      <div role="status">{said && <span className="sr-only">{said}</span>}</div>
      {error && (
        <div className="space-y-2">
          <StatusLine status={{ kind: "error", text: error }} />
          <button
            type="button"
            onClick={load}
            className="min-h-11 rounded-xl px-4 text-sm font-semibold ring-1 ring-zinc-300 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:ring-zinc-600 dark:hover:bg-zinc-800"
          >
            {t("pwa.devices.retry")}
          </button>
        </div>
      )}
      {!state && !error && (
        <div
          role="status"
          aria-label={t("pwa.devices.loading")}
          className="space-y-2"
          data-testid="push-devices-loading"
        >
          {[0, 1].map((i) => (
            <div key={i} className="h-14 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-800/60" />
          ))}
        </div>
      )}
      {state && state.devices.length === 0 && (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t("pwa.devices.empty")}</p>
      )}
      <ul className="space-y-2">
        {state?.devices.map((d) => {
          const name = d.label || t("pwa.devices.unknown");
          return (
            <li
              key={d.id}
              className="flex items-center justify-between gap-3 rounded-xl bg-zinc-50 px-3 py-2 dark:bg-zinc-800/60"
            >
              <div className="min-w-0">
                <p className="flex min-w-0 items-center gap-2 text-sm font-medium">
                  <span className="truncate">{name}</span>
                  {d.id === state.thisId && (
                    <span className="shrink-0 rounded bg-sky-100 px-1.5 py-0.5 text-xs font-medium text-sky-900 dark:bg-sky-500/25 dark:text-sky-100">
                      {t("pwa.devices.this")}
                    </span>
                  )}
                </p>
                <p className="truncate text-xs text-zinc-600 dark:text-zinc-400">
                  {t(`pwa.devices.service.${serviceKey(d.service)}`)} ·{" "}
                  {t("pwa.devices.lastSeen", { date: date(d.lastSeen) })}
                </p>
              </div>
              <button
                type="button"
                disabled={busy === d.id}
                onClick={() => void remove(d.id)}
                aria-label={t("pwa.devices.removeLabel", { name })}
                className="min-h-11 min-w-11 shrink-0 rounded-xl px-3 text-sm font-semibold text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 disabled:opacity-50 dark:text-red-300 dark:hover:bg-red-950/40"
              >
                {t("pwa.devices.remove")}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
