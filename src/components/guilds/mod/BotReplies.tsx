import { useDynamicT } from "../../../i18n/core";
import { clearBotNotice, dismissBotReply, useGuilds } from "../../../lib/guilds/guildStore";
import { MessageContent } from "../MessageContent";
import { XIcon } from "../../ui";

/** Private bot replies to my slash commands (only I see them, they are never stored) and why a command did not run. */
export function BotReplies({ channelId }: { channelId: string }) {
  const t = useDynamicT();
  const replies = useGuilds((s) => s.botReplies);
  const notice = useGuilds((s) => s.botNotice);
  const mine = replies.filter((r) => r.channelId === channelId);
  return (
    <div className="px-4 pb-1">
      {notice && (
        <p role="alert" className="flex items-center gap-2 text-sm text-red-700 dark:text-red-300">
          <span className="flex-1">
            {t(
              `guild.mod.slash.err.${notice.code === "missing" || notice.code === "type" ? notice.code + "Any" : notice.code}`,
            )}
          </span>
          <button
            type="button"
            onClick={clearBotNotice}
            aria-label={t("guild.mod.slash.dismiss")}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500 dark:hover:bg-zinc-800"
          >
            <XIcon className="size-4" />
          </button>
        </p>
      )}
      {mine.map((r) => (
        <div
          key={r.id}
          role="status"
          className="mt-1 flex items-start gap-2 rounded-lg border border-zinc-200 bg-zinc-50 p-2 text-sm dark:border-zinc-700 dark:bg-zinc-800"
        >
          <div className="min-w-0 flex-1">
            <p className="text-xs text-zinc-600 dark:text-zinc-300">
              {t("guild.mod.slash.reply", { bot: r.botName, command: r.command })}
            </p>
            <MessageContent text={r.content} plainMentions />
          </div>
          <button
            type="button"
            onClick={() => dismissBotReply(r.id)}
            aria-label={t("guild.mod.slash.dismiss")}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-sky-500 dark:hover:bg-zinc-700"
          >
            <XIcon className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
