import { SLOWMODE_PRESETS } from "../../../../shared/automod";
import { useDynamicT } from "../../../i18n/core";
import { guildApi } from "../../../lib/guilds/guildApi";
import { refreshStructure, useGuilds } from "../../../lib/guilds/guildStore";
import { Alert, btnPlain, useRun } from "./shared";

/** One tap per channel: off, 5 s, 15 s or 1 minute. Uses the same endpoint (and audit row) as any slow-mode edit. */
export default function SlowmodePicker({ channelId }: { channelId: string }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const current = useGuilds((s) => s.structure?.channels.find((c) => c.id === channelId)?.slowMode ?? 0);
  const { busy, error, run } = useRun();
  const set = (secs: number) => {
    if (guildId && secs !== current)
      void run(async () => {
        await guildApi.editChannel(guildId, channelId, { slowMode: secs });
        await refreshStructure();
      });
  };
  const preset = (SLOWMODE_PRESETS as readonly number[]).includes(current);
  return (
    <fieldset className="mt-3">
      <legend className="text-sm font-medium">{t("guild.mod.slow.title")}</legend>
      <p className="mb-2 text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.slow.help")}</p>
      <div role="radiogroup" aria-label={t("guild.mod.slow.title")} className="flex flex-wrap gap-2">
        {SLOWMODE_PRESETS.map((s) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={current === s}
            disabled={busy}
            onClick={() => set(s)}
            className={`${btnPlain} ${current === s ? "ring-2 ring-accent" : ""}`}
          >
            {t(`guild.mod.slow.s${s}`)}
          </button>
        ))}
      </div>
      {!preset && (
        <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.slow.other", { n: current })}</p>
      )}
      <Alert message={error} />
    </fieldset>
  );
}
