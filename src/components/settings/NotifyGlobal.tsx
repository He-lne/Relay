import { useEffect, useId, useState } from "react";
import { getDef, type Values } from "../../../shared/settings";
import { intlLocale, useDynamicT } from "../../i18n/core";
import { loadSocialStrings } from "../../i18n/socialStrings";
import { settingsStore } from "../../lib/settingsStore";
import { playMessageSound } from "../../lib/sound";
import { knownTimeZones, useSettingsSnapshot } from "../../lib/notify/useNotifyPrefs";
import { SectionTitle, StatusLine, ToggleRow } from "./settingsShared";

const field = "min-h-11 rounded-xl border border-zinc-200 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800";

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const parseHhmm = (v: string): number | null => {
  const m = /^(\d{2}):(\d{2})$/.exec(v);
  return m ? Math.min(1435, Math.round((Number(m[1]) * 60 + Number(m[2])) / 5) * 5) : null;
};

/** Account-wide notification levels, quiet hours, volume and badge style (Phase 7c). Server and channel overrides live in the server menu. */
export function NotifyGlobal() {
  const t = useDynamicT();
  const snap = useSettingsSnapshot();
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  useEffect(() => void loadSocialStrings(), []);
  const user: Values = snap.doc.user;
  const val = <T extends string | number | boolean>(key: string): T => (user[key] ?? getDef(key)!.default) as T;
  const put = (key: string, value: unknown) => {
    const r = settingsStore().set("user", key, value);
    setError(r.ok ? null : t(r.reason === "blob_too_large" ? "social.notify.tooMany" : "social.notify.failed"));
  };

  const level = val<string>("notifyLevel") === "inherit" ? "all" : val<string>("notifyLevel");
  const days = val<string>("notifyQuietDays");
  const quiet = val<boolean>("notifyQuiet");
  const [vol, setVol] = useState<number | null>(null);
  const volume = vol ?? val<number>("notifyVolume");
  const [tz, setTz] = useState<string | null>(null);
  const tzShown = tz ?? val<string>("notifyQuietTz");
  const dayName = (d: number) =>
    new Intl.DateTimeFormat(intlLocale(), { weekday: "short" }).format(new Date(2023, 0, 1 + d));
  const commitVolume = () => {
    if (vol === null) return;
    put("notifyVolume", vol);
    playMessageSound(vol);
    setVol(null);
  };

  return (
    <section className="space-y-4" aria-labelledby={`${id}-t`}>
      <SectionTitle title={t("social.notify.globalTitle")} hint={t("social.notify.globalHint")} />
      <span id={`${id}-t`} className="sr-only">
        {t("social.notify.globalTitle")}
      </span>

      <fieldset>
        <legend className="text-sm font-medium">{t("social.notify.level")}</legend>
        <div className="mt-1 space-y-1" role="radiogroup" aria-label={t("social.notify.level")}>
          {(["all", "mentions", "nothing"] as const).map((l) => (
            <label
              key={l}
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              <input
                type="radio"
                name={`${id}-level`}
                className="size-5"
                checked={level === l}
                onChange={() => put("notifyLevel", l)}
              />
              {t(`social.notify.level.${l}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <ToggleRow
        title={t("social.notify.suppressEveryone")}
        description={t("social.notify.suppressEveryoneHelp")}
        checked={val<string>("notifySuppressEveryone") === "on"}
        onChange={() => put("notifySuppressEveryone", val<string>("notifySuppressEveryone") === "on" ? "off" : "on")}
      />
      <ToggleRow
        title={t("social.notify.suppressRoles")}
        description={t("social.notify.suppressRolesHelp")}
        checked={val<string>("notifySuppressRoles") === "on"}
        onChange={() => put("notifySuppressRoles", val<string>("notifySuppressRoles") === "on" ? "off" : "on")}
      />

      <ToggleRow
        title={t("settings.notifyQuiet.label")}
        description={t("settings.notifyQuiet.help")}
        checked={quiet}
        onChange={() => put("notifyQuiet", !quiet)}
      />
      {quiet && (
        <div className="space-y-3 rounded-2xl bg-zinc-50 p-4 dark:bg-zinc-800/60">
          <div className="flex flex-wrap gap-4">
            <label className="text-sm font-medium">
              {t("settings.notifyQuietStart.label")}
              <input
                type="time"
                step={300}
                className={`${field} mt-1 block`}
                value={hhmm(val<number>("notifyQuietStart"))}
                onChange={(e) => {
                  const m = parseHhmm(e.target.value);
                  if (m !== null) put("notifyQuietStart", m);
                }}
              />
            </label>
            <label className="text-sm font-medium">
              {t("settings.notifyQuietEnd.label")}
              <input
                type="time"
                step={300}
                className={`${field} mt-1 block`}
                value={hhmm(val<number>("notifyQuietEnd"))}
                onChange={(e) => {
                  const m = parseHhmm(e.target.value);
                  if (m !== null) put("notifyQuietEnd", m);
                }}
              />
            </label>
          </div>
          <fieldset>
            <legend className="text-sm font-medium">{t("settings.notifyQuietDays.label")}</legend>
            <div className="mt-1 flex flex-wrap gap-1">
              {[0, 1, 2, 3, 4, 5, 6].map((d) => {
                const on = days.includes(String(d));
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      put(
                        "notifyQuietDays",
                        [0, 1, 2, 3, 4, 5, 6].filter((x) => (x === d ? !on : days.includes(String(x)))).join(""),
                      )
                    }
                    className={`min-h-11 min-w-11 rounded-xl px-2 text-sm ring-1 ${
                      on
                        ? "bg-accent/15 font-semibold ring-2 ring-accent"
                        : "ring-zinc-200 hover:bg-zinc-100 dark:ring-zinc-700 dark:hover:bg-zinc-800"
                    }`}
                  >
                    {dayName(d)}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <label className="block text-sm font-medium">
            {t("settings.notifyQuietTz.label")}
            <input
              className={`${field} mt-1 block w-full`}
              dir="ltr"
              list={`${id}-tz`}
              value={tzShown}
              onChange={(e) => setTz(e.target.value)}
              onBlur={() => {
                if (tz !== null) put("notifyQuietTz", tz.trim() || "auto");
                setTz(null);
              }}
            />
            <datalist id={`${id}-tz`}>
              <option value="auto" />
              {knownTimeZones().map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
            <span className="mt-1 block text-xs font-normal text-zinc-600 dark:text-zinc-300">
              {t("settings.notifyQuietTz.help")}
            </span>
          </label>
        </div>
      )}

      <label className="block text-sm font-medium">
        {t("settings.notifyVolume.label")}: <span className="tabular-nums">{volume}%</span>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={volume}
          className="mt-1 block min-h-11 w-full"
          onChange={(e) => setVol(Number(e.target.value))}
          onPointerUp={commitVolume}
          onKeyUp={commitVolume}
          onBlur={commitVolume}
        />
      </label>

      <fieldset>
        <legend className="text-sm font-medium">{t("settings.notifyBadge.label")}</legend>
        <div className="mt-1 space-y-1" role="radiogroup" aria-label={t("settings.notifyBadge.label")}>
          {(["count", "dot", "none"] as const).map((b) => (
            <label
              key={b}
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              <input
                type="radio"
                name={`${id}-badge`}
                className="size-5"
                checked={val<string>("notifyBadge") === b}
                onChange={() => put("notifyBadge", b)}
              />
              {t(`settings.notifyBadge.option.${b}`)}
            </label>
          ))}
        </div>
      </fieldset>
      {error && <StatusLine status={{ kind: "error", text: error }} />}
    </section>
  );
}
