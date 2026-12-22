import { useDynamicT } from "../../../i18n/core";
import { dismissRemoval, useGuilds } from "../../../lib/guilds/guildStore";
import { XIcon } from "../../ui";
import { FOCUS } from "./shared";

/** "A moderator removed your message" placeholders for the open channel. Text nodes only; dismissable. */
export function RemovedNotices({ channelId }: { channelId: string }) {
  const t = useDynamicT();
  const all = useGuilds((s) => s.removals);
  const mine = all.filter((r) => r.channelId === channelId);
  if (mine.length === 0) return null;
  return (
    <ul className="px-4 pb-1" aria-label={t("guild.mod.removed.list")}>
      {mine.map((r) => (
        <li
          key={`${r.channelId}:${r.id}`}
          className="mb-1 flex items-center gap-2 rounded-lg border border-zinc-300 bg-zinc-50 ps-3 text-sm italic text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
        >
          <span role="status" className="min-w-0 flex-1 py-2 [overflow-wrap:anywhere]">
            {r.reason ? t("guild.mod.removed.withReason", { reason: r.reason }) : t("guild.mod.removed.text")}
          </span>
          <button
            type="button"
            onClick={() => dismissRemoval(r)}
            aria-label={t("guild.mod.removed.dismiss")}
            className={`inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-zinc-200 dark:hover:bg-zinc-700 ${FOCUS}`}
          >
            <XIcon className="size-4" />
          </button>
        </li>
      ))}
    </ul>
  );
}
