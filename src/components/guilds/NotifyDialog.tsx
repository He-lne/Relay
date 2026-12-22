import { useState } from "react";
import { useDynamicT, formatDate } from "../../i18n/core";
import { mute, unmute, writeNotify, type MuteChoice } from "../../lib/notify/muteActions";
import { scopeFrom } from "../../lib/notify/prefs";
import { isMuted, type Tri } from "../../lib/notify/resolver";
import { useSettingsSnapshot } from "../../lib/notify/useNotifyPrefs";
import { useDialog } from "../useDialog";

const LEVELS = ["inherit", "all", "mentions", "nothing"] as const;
const MUTES: { choice: MuteChoice; key: string }[] = [
  { choice: 15, key: "social.notify.mute15" },
  { choice: 60, key: "social.notify.mute60" },
  { choice: 480, key: "social.notify.mute480" },
  { choice: 1440, key: "social.notify.mute1440" },
  { choice: "forever", key: "social.notify.muteForever" },
];
const btn =
  "min-h-11 rounded-xl px-3 text-sm font-medium ring-1 ring-zinc-300 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:ring-zinc-600 dark:hover:bg-zinc-800";

/** Notification settings for one server (channelId omitted) or one channel. Everything goes through the debounced settings store. */
export function NotifyDialog({
  guildId,
  title,
  channelId,
  onClose,
}: {
  guildId: string;
  /** Server or channel name, shown in the heading. */
  title: string;
  channelId?: string;
  onClose: () => void;
}) {
  const t = useDynamicT();
  const dialog = useDialog(onClose);
  const snap = useSettingsSnapshot();
  const [error, setError] = useState<string | null>(null);
  const scope = channelId ? "userChannel" : "userServer";
  const id = channelId ?? guildId;
  const mine = scopeFrom(snap.doc[scope][id]);
  const parent = channelId ? scopeFrom(snap.doc.userServer[guildId]) : undefined;
  const now = Date.now();
  const muted = isMuted(now, channelId ? parent : mine, channelId ? mine : undefined);
  const until = mine?.muteUntil ?? 0;

  const run = (r: ReturnType<typeof unmute>) =>
    setError(r.ok ? null : t(r.reason === "too_many" ? "social.notify.tooMany" : "social.notify.failed"));
  const write = (key: string, value: unknown) => run(writeNotify(scope, id, key, value));
  const tri = (v: Tri | undefined) => (v === "on" ? "on" : v === "off" ? "off" : "inherit");

  return (
    <div
      className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-3 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        {...dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="notify-title"
        onClick={(e) => e.stopPropagation()}
        className="pop-in max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl ring-1 ring-zinc-900/10 dark:bg-zinc-900 dark:ring-white/10"
      >
        <h2 id="notify-title" className="text-lg font-semibold">
          {t(channelId ? "social.notify.titleChannel" : "social.notify.titleServer", { name: title })}
        </h2>

        <fieldset className="mt-4">
          <legend className="text-sm font-medium">{t("social.notify.level")}</legend>
          <div className="mt-1 space-y-1" role="radiogroup" aria-label={t("social.notify.level")}>
            {LEVELS.map((l) => (
              <label
                key={l}
                className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <input
                  type="radio"
                  name="notify-level"
                  className="size-5"
                  checked={(mine?.level ?? "inherit") === l}
                  onChange={() => write("notifyLevel", l)}
                />
                {t(`social.notify.level.${l}`)}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="mt-3 space-y-1">
          {(
            [
              ["notifySuppressEveryone", "social.notify.suppressEveryone", mine?.suppressEveryone],
              ["notifySuppressRoles", "social.notify.suppressRoles", mine?.suppressRoles],
            ] as const
          ).map(([key, label, v]) => (
            <label
              key={key}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl px-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              <span>{t(label)}</span>
              <select
                aria-label={t(label)}
                value={tri(v)}
                onChange={(e) => write(key, e.target.value)}
                className="min-h-11 rounded-xl border border-zinc-300 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-800"
              >
                <option value="inherit">{t("social.notify.useDefault")}</option>
                <option value="on">{t("social.notify.on")}</option>
                <option value="off">{t("social.notify.off")}</option>
              </select>
            </label>
          ))}
        </div>

        <fieldset className="mt-4">
          <legend className="text-sm font-medium">{t("social.notify.mute")}</legend>
          <p role="status" className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">
            {muted && until > now
              ? until >= 4102444800000
                ? t("social.notify.mutedForever")
                : t("social.notify.mutedUntil", {
                    time: formatDate(until, { dateStyle: "medium", timeStyle: "short" }),
                  })
              : muted
                ? t("social.notify.mutedByServer")
                : t("social.notify.notMuted")}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {MUTES.map((m) => (
              <button key={m.key} type="button" className={btn} onClick={() => run(mute(scope, id, m.choice))}>
                {t(m.key)}
              </button>
            ))}
            {(until > now || muted) && (
              <button type="button" className={btn} onClick={() => run(unmute(scope, id))}>
                {t("social.notify.unmute")}
              </button>
            )}
          </div>
        </fieldset>

        {(error || snap.tooLarge) && (
          <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">
            {error ?? t("social.notify.tooMany")}
          </p>
        )}
        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-ink"
          >
            {t("social.done")}
          </button>
        </div>
      </div>
    </div>
  );
}
