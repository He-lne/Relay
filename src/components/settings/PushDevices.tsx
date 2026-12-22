import { useCallback, useEffect, useState } from "react";
import { intlLocale, useDynamicT } from "../../i18n/core";
import { loadPwaStrings } from "../../i18n/pwaStrings";
import { listDevices, removeDevice, type PushDevice } from "../../lib/pwaPush";
import { SectionTitle, StatusLine } from "./settingsShared";

/** The devices that receive push for this account, with a remove button each (this device is marked). */
export function PushDevices({ refreshKey = 0 }: { refreshKey?: number }) {
  const t = useDynamicT();
  const [state, setState] = useState<{ devices: PushDevice[]; thisId: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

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
    try {
      await removeDevice(id);
      load();
    } catch {
      setError(t("pwa.devices.failed"));
    } finally {
      setBusy(null);
    }
  }

  const date = (ms: number) => new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium" }).format(ms);

  return (
    <section aria-labelledby="push-devices-title" className="space-y-2" data-testid="push-devices">
      <div id="push-devices-title">
        <SectionTitle title={t("pwa.devices.title")} hint={t("pwa.devices.hint")} />
      </div>
      {error && <StatusLine status={{ kind: "error", text: error }} />}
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
                <p className="truncate text-sm font-medium">
                  {name}
                  {d.id === state.thisId && (
                    <span className="ms-2 rounded bg-sky-100 px-1.5 py-0.5 text-xs font-medium text-sky-900 dark:bg-sky-500/25 dark:text-sky-100">
                      {t("pwa.devices.this")}
                    </span>
                  )}
                </p>
                <p className="truncate text-xs text-zinc-600 dark:text-zinc-400">
                  {d.service} · {t("pwa.devices.lastSeen", { date: date(d.lastSeen) })}
                </p>
              </div>
              <button
                type="button"
                disabled={busy === d.id}
                onClick={() => void remove(d.id)}
                aria-label={t("pwa.devices.removeLabel", { name })}
                className="min-h-11 shrink-0 rounded-xl px-3 text-sm font-semibold text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 disabled:opacity-50 dark:text-red-300 dark:hover:bg-red-950/40"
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
