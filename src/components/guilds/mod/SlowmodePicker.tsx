import { useState } from "react";
import { SLOWMODE_PRESETS } from "../../../../shared/automod";
import { useDynamicT } from "../../../i18n/core";
import { guildApi } from "../../../lib/guilds/guildApi";
import { refreshStructure, useGuilds } from "../../../lib/guilds/guildStore";
import { Alert, useRun } from "./shared";

/** One tap per channel: off, 5 s, 15 s or 1 minute. Uses the same endpoint (and audit row) as any slow-mode edit. */
export default function SlowmodePicker({ channelId }: { channelId: string }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const current = useGuilds((s) => s.structure?.channels.find((c) => c.id === channelId)?.slowMode ?? 0);
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState(false);
  const set = async (secs: number) => {
    if (!guildId || secs === current) return;
    setSaved(false);
    const ok = await run(async () => {
      await guildApi.editChannel(guildId, channelId, { slowMode: secs });
      await refreshStructure();
    });
    if (ok) setSaved(true);
  };
  const preset = (SLOWMODE_PRESETS as readonly number[]).includes(current);
  // Native radios: arrow keys, one tab stop and the checked state come from the browser. The ring is a second cue.
  return (
    <fieldset className="mt-3">
      <legend className="text-sm font-medium">{t("guild.mod.slow.title")}</legend>
      <p className="mb-2 text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.slow.help")}</p>
      <div className="flex flex-wrap gap-2">
        {SLOWMODE_PRESETS.map((s) => (
          <label
            key={s}
            className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-zinc-100 px-4 text-sm font-medium text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100 ${
              current === s ? "ring-2 ring-accent" : ""
            }`}
          >
            <input
              type="radio"
              name={`slow-${channelId}`}
              className="size-5"
              checked={current === s}
              disabled={busy}
              onChange={() => void set(s)}
            />
            {t(`guild.mod.slow.s${s}`)}
          </label>
        ))}
      </div>
      {!preset && (
        <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.slow.other", { n: current })}</p>
      )}
      <p role="status" className="mt-2 text-sm text-emerald-700 dark:text-emerald-400">
        {saved ? t("guild.mod.slow.saved") : ""}
      </p>
      <Alert message={error} />
    </fieldset>
  );
}
