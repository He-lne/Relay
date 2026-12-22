import { useEffect } from "react";
import { useDynamicT } from "../../../i18n/core";
import type { SlashMatch } from "../../../lib/guilds/slash";

/** Listbox of bot commands for the composer. The textarea keeps focus (aria-activedescendant), so this is presentational. */
export function SlashPicker({
  id,
  options,
  active,
  onPick,
}: {
  id: string;
  options: SlashMatch[];
  active: number;
  onPick: (m: SlashMatch) => void;
}) {
  const t = useDynamicT();
  // Arrow keys can move past the visible rows: keep the active option in view.
  useEffect(() => {
    document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [id, active]);
  return (
    <div className="absolute inset-x-3 bottom-full z-10 mb-1 rounded-lg border border-zinc-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-800">
      <ul id={id} role="listbox" aria-label={t("guild.mod.slash.list")} className="max-h-56 overflow-y-auto p-1">
        {options.map((m, i) => (
          <li
            key={`${m.bot.id}:${m.command.name}`}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === active}
            // mousedown, so the textarea keeps focus
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(m);
            }}
            className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-3 text-sm ${
              i === active ? "bg-sky-100 dark:bg-sky-500/25" : "hover:bg-zinc-100 dark:hover:bg-zinc-700"
            }`}
          >
            <span className="max-w-[55%] min-w-0 shrink-0 truncate font-medium" dir="ltr">
              /{m.command.name}
              {m.command.options.map((o) => (
                <span key={o.name} className="text-zinc-500 dark:text-zinc-400">
                  {o.required ? ` <${o.name}>` : ` [${o.name}]`}
                </span>
              ))}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs text-zinc-600 dark:text-zinc-300">
              {m.command.description}
            </span>
            <span className="max-w-[30%] shrink-0 truncate text-xs text-zinc-500 dark:text-zinc-400">{m.bot.name}</span>
          </li>
        ))}
      </ul>
      <p className="border-t border-zinc-200 px-3 py-1.5 text-xs text-zinc-600 dark:border-zinc-700 dark:text-zinc-300">
        {t("guild.mod.slash.warn")}
      </p>
    </div>
  );
}
