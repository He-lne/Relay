import { useState } from "react";
import { AUDIT_LIMITS, NOTIFY_LEVELS, type NotifyLevel } from "../../../../shared/moderation";
import { useDynamicT } from "../../../i18n/core";
import { guildApi } from "../../../lib/guilds/guildApi";
import { refreshStructure, useGuilds } from "../../../lib/guilds/guildStore";
import { Alert, btnPlain, field, useRun } from "./shared";

/** Server-wide defaults a manager sets: the notification level for people who have not chosen, and audit retention. */
export default function ServerDefaults() {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const settings = useGuilds((s) => s.structure?.settings);
  const [level, setLevel] = useState<NotifyLevel>(settings?.defaultNotifyLevel ?? "all");
  const [days, setDays] = useState(String(settings?.auditRetentionDays ?? AUDIT_LIMITS.retentionDefault));
  const clampDays = (v: string) => {
    const n = Math.round(Number(v));
    if (v.trim() === "" || !Number.isFinite(n)) return settings?.auditRetentionDays ?? AUDIT_LIMITS.retentionDefault;
    return Math.min(AUDIT_LIMITS.retentionMax, Math.max(AUDIT_LIMITS.retentionMin, n));
  };
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useRun();

  const save = async () => {
    if (!guildId) return;
    setSaved(false);
    const keep = clampDays(days);
    setDays(String(keep));
    if (
      await run(async () => {
        await guildApi.setServerSettings(guildId, { defaultNotifyLevel: level, auditRetentionDays: keep });
        await refreshStructure();
      })
    )
      setSaved(true);
  };

  return (
    <section className="mt-6 border-t border-zinc-200 pt-4 dark:border-zinc-800">
      <h3 className="text-sm font-semibold">{t("guild.mod.defaults.title")}</h3>
      <div className="mt-3">
        <label htmlFor="sd-notify" className="mb-1.5 block text-sm font-medium">
          {t("guild.mod.defaults.notify")}
        </label>
        <select
          id="sd-notify"
          className={field}
          value={level}
          onChange={(e) => setLevel(e.target.value as NotifyLevel)}
          aria-describedby="sd-notify-help"
        >
          {NOTIFY_LEVELS.map((l) => (
            <option key={l} value={l}>
              {t(`guild.mod.defaults.notify.${l}`)}
            </option>
          ))}
        </select>
        <p id="sd-notify-help" className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">
          {t("guild.mod.defaults.notifyHelp")}
        </p>
      </div>
      <div className="mt-3">
        <label htmlFor="sd-days" className="mb-1.5 block text-sm font-medium">
          {t("guild.mod.defaults.retention")}
        </label>
        <input
          id="sd-days"
          type="number"
          inputMode="numeric"
          min={AUDIT_LIMITS.retentionMin}
          max={AUDIT_LIMITS.retentionMax}
          value={days}
          onChange={(e) => setDays(e.target.value)}
          onBlur={() => setDays(String(clampDays(days)))}
          className={field}
          aria-describedby="sd-days-help"
        />
        <p id="sd-days-help" className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">
          {t("guild.mod.defaults.retentionHelp")}
        </p>
      </div>
      <Alert message={error} />
      <div className="mt-3 flex items-center gap-3">
        <button type="button" className={btnPlain} disabled={busy} onClick={() => void save()}>
          {t("guild.manage.save")}
        </button>
        <span role="status" className="text-sm text-emerald-700 dark:text-emerald-400">
          {saved ? t("guild.manage.saved") : ""}
        </span>
      </div>
    </section>
  );
}
