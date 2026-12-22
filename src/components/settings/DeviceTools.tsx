import { useState } from "react";
import { useDynamicT } from "../../i18n";
import { ConfirmDialog } from "../Dialogs";
import {
  clearLocalCaches,
  collectDiagnostics,
  formatBytes,
  localStorageRows,
  storageEstimate,
  type StorageRow,
} from "../../lib/diagnostics";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const btn = `min-h-11 rounded-xl px-4 text-sm font-semibold ring-1 ring-zinc-200 transition hover:bg-zinc-50 disabled:opacity-40 dark:ring-zinc-700 dark:hover:bg-zinc-800 ${focusRing}`;

/** Per-device tools: clear caches, storage inspector, copy diagnostics. Nothing here is synced or sent anywhere. */
export default function DeviceTools() {
  const t = useDynamicT();
  const [confirm, setConfirm] = useState(false);
  const [say, setSay] = useState<{ error: boolean; text: string } | null>(null);
  const [rows, setRows] = useState<StorageRow[] | null>(null);
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null);
  const [manual, setManual] = useState("");

  async function inspect() {
    setRows(localStorageRows());
    setEstimate(await storageEstimate());
    setSay({ error: false, text: t("appearance.device.inspected") });
  }

  async function copyDiagnostics() {
    let egress: string | undefined;
    try {
      egress = (await import("../../lib/voice/voiceStore")).voiceSnapshot().egress;
    } catch {
      /* voice never loaded: level unknown */
    }
    const text = collectDiagnostics(egress);
    try {
      await navigator.clipboard.writeText(text);
      setManual("");
      setSay({ error: false, text: t("appearance.device.copied") });
    } catch {
      setManual(text);
      setSay({ error: true, text: t("appearance.device.copyFailed") });
    }
  }

  return (
    <div className="space-y-5" data-testid="device-tools">
      <p className="text-sm text-zinc-500 dark:text-zinc-400">{t("appearance.device.intro")}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={() => setConfirm(true)}>
          {t("appearance.device.clear")}
        </button>
        <button type="button" className={btn} onClick={() => void inspect()}>
          {t("appearance.device.inspect")}
        </button>
        <button type="button" className={btn} onClick={() => void copyDiagnostics()}>
          {t("appearance.device.copy")}
        </button>
      </div>
      <p className="text-xs text-zinc-500 dark:text-zinc-400">{t("appearance.device.privacy")}</p>

      {rows && (
        <div>
          {estimate && (
            <p className="mb-2 text-sm">
              {t("appearance.device.estimate", {
                used: formatBytes(estimate.usage),
                quota: formatBytes(estimate.quota),
              })}
            </p>
          )}
          <table className="w-full text-sm">
            <caption className="sr-only">{t("appearance.device.tableCaption")}</caption>
            <thead>
              <tr className="text-start text-xs text-zinc-500 dark:text-zinc-400">
                <th scope="col" className="py-1 text-start font-medium">
                  {t("appearance.device.key")}
                </th>
                <th scope="col" className="py-1 text-end font-medium">
                  {t("appearance.device.size")}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 20).map((r) => (
                <tr key={r.name} className="border-t border-zinc-200 dark:border-zinc-800">
                  <td className="py-1.5 pe-2 font-mono text-xs break-all" dir="ltr">
                    {r.name}
                  </td>
                  <td className="py-1.5 text-end tabular-nums">{formatBytes(r.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {manual && (
        <label className="block text-sm">
          {t("appearance.device.manual")}
          <textarea
            readOnly
            value={manual}
            rows={8}
            dir="ltr"
            className="mt-1 w-full rounded-xl border border-zinc-200 bg-white p-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-800"
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
      )}

      <p
        role={say?.error ? "alert" : "status"}
        aria-live="polite"
        className={`min-h-5 text-sm ${say?.error ? "text-red-700 dark:text-red-300" : "text-emerald-700 dark:text-emerald-300"}`}
      >
        {say?.text}
      </p>

      {confirm && (
        <ConfirmDialog
          title={t("appearance.device.clearTitle")}
          message={t("appearance.device.clearBody")}
          confirmLabel={t("appearance.device.clear")}
          danger
          onConfirm={async () => {
            await clearLocalCaches();
            setRows(null);
            setSay({ error: false, text: t("appearance.device.cleared") });
          }}
          onClose={() => setConfirm(false)}
        />
      )}
    </div>
  );
}
