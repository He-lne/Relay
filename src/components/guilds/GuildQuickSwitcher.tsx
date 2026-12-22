import { useEffect, useMemo, useRef, useState } from "react";
import type { ChannelInfo } from "../../../shared/types/guilds";
import { useDynamicT } from "../../i18n/core";
import { matchChannels } from "../../lib/guilds/shellActions";
import { useDialog } from "../useDialog";
import { SearchIcon } from "../ui";
import { UnreadBadge } from "./ChannelTree";

/** Ctrl/Cmd+K inside a server: type a few letters of a channel, press Enter. */
export function GuildQuickSwitcher({
  channels,
  onPick,
  onClose,
}: {
  channels: ChannelInfo[];
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const t = useDynamicT();
  const dialog = useDialog(onClose);
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const results = useMemo(() => matchChannels(channels, q), [channels, q]);

  useEffect(() => setIndex(0), [q]);
  useEffect(() => {
    listRef.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const choose = (c: ChannelInfo | undefined) => {
    if (!c) return;
    onPick(c.id);
    onClose();
  };

  return (
    <div
      className="fade-in fixed inset-0 z-50 flex items-start justify-center bg-zinc-950/50 px-3 pt-[max(4rem,12vh)] backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        {...dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("guild.shell.switcher.title")}
        onClick={(e) => e.stopPropagation()}
        className="pop-in flex max-h-[70dvh] w-full max-w-lg flex-col overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-zinc-900/10 dark:bg-zinc-900 dark:ring-white/10"
      >
        <div className="relative border-b border-zinc-200 dark:border-zinc-800">
          <SearchIcon className="pointer-events-none absolute start-5 top-1/2 size-5 -translate-y-1/2 text-zinc-400" />
          <input
            autoFocus
            value={q}
            role="combobox"
            aria-expanded="true"
            aria-controls="gs-switcher-list"
            aria-activedescendant={results[index] ? `gs-sw-${results[index].id}` : undefined}
            aria-label={t("guild.shell.switcher.placeholder")}
            placeholder={t("guild.shell.switcher.placeholder")}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(results.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                choose(results[index]);
              }
            }}
            className="min-h-14 w-full bg-transparent pe-4 ps-12 text-base outline-none"
          />
        </div>
        <ul ref={listRef} id="gs-switcher-list" role="listbox" className="overflow-y-auto p-2">
          {results.length === 0 && (
            <li className="p-4 text-center text-sm text-zinc-500">{t("guild.shell.switcher.empty")}</li>
          )}
          {results.map((c, i) => (
            <li
              key={c.id}
              id={`gs-sw-${c.id}`}
              role="option"
              aria-selected={i === index}
              onMouseMove={() => setIndex(i)}
              onClick={() => choose(c)}
              className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm ${i === index ? "bg-accent/15" : ""}`}
            >
              <span aria-hidden="true" className="opacity-60">
                #
              </span>
              <span className="truncate">{c.name}</span>
              <UnreadBadge count={c.unread} />
            </li>
          ))}
        </ul>
        <p className="border-t border-zinc-200 px-4 py-2 text-xs text-zinc-500 dark:border-zinc-800">
          {t("guild.shell.switcher.hint")}
        </p>
      </div>
    </div>
  );
}
