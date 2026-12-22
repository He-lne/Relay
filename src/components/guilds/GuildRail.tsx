import type { GuildSummary } from "../../../shared/types/guilds";
import { useDynamicT } from "../../i18n/core";
import { useGuilds } from "../../lib/guilds/guildStore";
import { guildInitials } from "../../lib/guilds/shellActions";
import { UnreadBadge } from "./ChannelTree";
import { ChatIcon, PlusIcon } from "../ui";

const tile =
  "relative flex size-11 shrink-0 items-center justify-center rounded-2xl text-sm font-semibold transition hover:rounded-xl";

/** Far-left strip: Direct messages (back to the normal app), one tile per server, add server. */
export function GuildRail({
  guilds,
  activeId,
  onSelect,
  onAdd,
  onDms,
}: {
  guilds: GuildSummary[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onDms: () => void;
}) {
  const t = useDynamicT();
  // Only the open server's unread state is known (the others are fetched when opened).
  const unread = useGuilds((s) => s.structure?.channels.reduce((n, c) => n + c.unread, 0) ?? 0);
  const mentions = useGuilds((s) => s.structure?.channels.reduce((n, c) => n + c.mentions, 0) ?? 0);
  return (
    <nav
      aria-label={t("guild.shell.rail")}
      className="safe-top flex w-[var(--rail-w,4.5rem)] shrink-0 flex-col items-center gap-2 overflow-y-auto bg-zinc-100 py-3 dark:bg-zinc-950"
    >
      <button
        onClick={onDms}
        title={t("guild.shell.dms")}
        aria-label={t("guild.shell.dms")}
        className={`${tile} bg-white text-zinc-600 hover:bg-accent hover:text-accent-ink dark:bg-zinc-800 dark:text-zinc-300`}
      >
        <ChatIcon className="size-5" />
      </button>
      <span aria-hidden="true" className="h-px w-8 bg-zinc-300 dark:bg-zinc-700" />
      <ul className="flex flex-col items-center gap-2">
        {guilds.map((g) => {
          const on = g.id === activeId;
          return (
            <li key={g.id} className="relative">
              {on && <span aria-hidden="true" className="absolute inset-y-2 -start-3 w-1 rounded-e-full bg-accent" />}
              <button
                onClick={() => onSelect(g.id)}
                title={g.name}
                aria-label={g.name}
                aria-current={on ? "true" : undefined}
                className={`${tile} ${on ? "rounded-xl bg-accent text-accent-ink" : "bg-white text-zinc-700 hover:bg-accent/20 dark:bg-zinc-800 dark:text-zinc-200"}`}
              >
                {guildInitials(g.name)}
              </button>
              {on && (mentions > 0 || unread > 0) && (
                <span className="pointer-events-none absolute -end-1 -bottom-1 flex">
                  {mentions > 0 ? <UnreadBadge count={mentions} mention /> : <UnreadBadge count={unread} />}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <button
        onClick={onAdd}
        title={t("guild.shell.addServer")}
        aria-label={t("guild.shell.addServer")}
        className={`${tile} border border-dashed border-zinc-400 text-accent-fg hover:bg-accent/10 dark:border-zinc-600`}
      >
        <PlusIcon className="size-5" />
      </button>
    </nav>
  );
}
