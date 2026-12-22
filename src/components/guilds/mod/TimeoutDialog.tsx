import { useState } from "react";
import { AUDIT_LIMITS } from "../../../../shared/moderation";
import { intlLocale, useDynamicT } from "../../../i18n/core";
import { liftTimeout, timeoutMember, useGuilds } from "../../../lib/guilds/guildStore";
import { shownName } from "../../../lib/guilds/names";
import { TIMEOUT_CHOICES, isTimedOut } from "../../../lib/guilds/modActions";
import { Sheet } from "../../Dialogs";
import { Spinner } from "../../ui";
import { Alert, ReasonField, btnPlain, btnPrimary, field, useRun } from "./shared";

/** Makes a member read-only for a while, or lifts a running timeout. The server enforces it; this only asks. */
export function TimeoutDialog({ userId, onClose }: { userId: string; onClose: () => void }) {
  const t = useDynamicT();
  const user = useGuilds((s) => s.users[userId]);
  const until = useGuilds((s) => s.members.find((m) => m.userId === userId)?.timeoutUntil ?? null);
  const name = shownName(user, userId);
  const [minutes, setMinutes] = useState<number>(60);
  const [reason, setReason] = useState("");
  const { busy, error, run } = useRun();
  const active = isTimedOut(until, Date.now());
  const label = (m: number) =>
    m < 60
      ? t("guild.mod.timeout.minutes", { n: m })
      : m < 1440
        ? t("guild.mod.timeout.hours", { n: m / 60 })
        : t("guild.mod.timeout.days", { n: m / 1440 });

  return (
    <Sheet
      title={t("guild.mod.timeout.title", { name })}
      onClose={onClose}
      dirty={reason.trim() !== ""}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <button
            type="button"
            className={btnPrimary}
            disabled={busy}
            onClick={async () =>
              (await run(() => timeoutMember(userId, minutes, reason.trim() || undefined))) && onClose()
            }
          >
            {busy && <Spinner />}
            {t("guild.mod.timeout.apply")}
          </button>
          {active && (
            <button
              type="button"
              className={btnPlain}
              disabled={busy}
              onClick={async () => (await run(() => liftTimeout(userId))) && onClose()}
            >
              {t("guild.mod.timeout.lift")}
            </button>
          )}
          <button type="button" className={btnPlain} onClick={onClose} disabled={busy}>
            {t("guild.mod.cancel")}
          </button>
        </div>
      }
    >
      <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.timeout.body", { name })}</p>
      {active && until !== null && (
        <p role="status" className="mt-2 text-sm font-medium">
          {t("guild.mod.timeout.running", { time: new Date(until).toLocaleString(intlLocale()) })}
        </p>
      )}
      <div className="mt-4">
        <label htmlFor="mod-timeout-len" className="mb-1.5 block text-sm font-medium">
          {t("guild.mod.timeout.length")}
        </label>
        <select
          id="mod-timeout-len"
          value={minutes}
          onChange={(e) => setMinutes(Number(e.target.value))}
          className={field}
        >
          {TIMEOUT_CHOICES.map((m) => (
            <option key={m} value={m}>
              {label(m)}
            </option>
          ))}
        </select>
      </div>
      <ReasonField
        id="mod-timeout-reason"
        label={t("guild.mod.reason")}
        help={t("guild.mod.reasonHelp")}
        value={reason}
        onChange={setReason}
        max={AUDIT_LIMITS.reason}
      />
      <Alert message={error} />
    </Sheet>
  );
}
