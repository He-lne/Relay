import { shownName } from "../../lib/guilds/names";
import { useEffect, useMemo, useState } from "react";
import { intlLocale, useDynamicT } from "../../i18n/core";
import { getSearchIndex, searchIndexEnabled } from "../../lib/guilds/searchIndex";
import {
  MAX_RESULTS,
  hasFilters,
  parseQuery,
  runSearch,
  snippet,
  type IndexedMessage,
} from "../../lib/guilds/searchQuery";
import { openChannel, useGuilds } from "../../lib/guilds/guildStore";
import { SearchIcon } from "../ui";
import { useDialog } from "../useDialog";

/** Ctrl/Cmd+Shift+F: search the messages this device has already shown (local index, nothing is sent anywhere). */
export function SearchPanel({ onClose, onPicked }: { onClose: () => void; onPicked?: (channelId: string) => void }) {
  const t = useDynamicT();
  const dialog = useDialog(onClose);
  const guildId = useGuilds((s) => s.activeGuild);
  const users = useGuilds((s) => s.users);
  const channels = useGuilds((s) => s.structure?.channels);
  const enabled = searchIndexEnabled();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<IndexedMessage[] | null>(null);
  const parsed = useMemo(() => parseQuery(text), [text]);

  const ctx = useMemo(() => {
    const names = new Map(channels?.map((c) => [c.id, c.name]));
    return {
      namesOf: (id: string) => {
        const u = users[id];
        return u ? [u.username, u.displayName, u.nickname].filter((x): x is string => !!x) : [];
      },
      channelName: (id: string) => names.get(id) ?? "",
    };
  }, [users, channels]);

  useEffect(() => {
    if (!enabled || !guildId || !hasFilters(parsed)) {
      setResults(null);
      setBusy(false);
      return;
    }
    let live = true;
    setBusy(true);
    const timer = setTimeout(() => {
      const index = getSearchIndex();
      runSearch((visit) => index.scan(guildId, visit), parsed, ctx)
        .then((r) => live && setResults(r))
        .catch(() => live && setResults([]))
        .finally(() => live && setBusy(false));
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [enabled, guildId, parsed, ctx]);

  const pick = (m: IndexedMessage) => {
    void openChannel(m.channelId);
    onPicked?.(m.channelId);
    onClose();
  };
  const count = results?.length ?? 0;
  const status = busy
    ? t("guild.search.searching")
    : results === null
      ? ""
      : count === 0
        ? t("guild.search.none")
        : t("guild.search.count", { count });
  const dateFmt = useMemo(() => new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium", timeStyle: "short" }), []);

  return (
    <div
      className="fade-in fixed inset-0 z-50 flex items-start justify-center bg-zinc-950/50 px-3 pt-[max(4rem,10vh)] backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        {...dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("guild.search.title")}
        onClick={(e) => e.stopPropagation()}
        className="pop-in flex max-h-[80dvh] w-full max-w-xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-zinc-900/10 dark:bg-zinc-900 dark:ring-white/10"
      >
        <div role="search" className="relative border-b border-zinc-200 dark:border-zinc-800">
          <SearchIcon className="pointer-events-none absolute start-5 top-1/2 size-5 -translate-y-1/2 text-zinc-400" />
          <input
            autoFocus
            type="search"
            value={text}
            disabled={!enabled}
            onChange={(e) => setText(e.target.value)}
            aria-label={t("guild.search.placeholder")}
            placeholder={t("guild.search.placeholder")}
            aria-describedby="gs-search-hint"
            className="min-h-14 w-full bg-transparent ps-12 pe-4 text-base outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500 placeholder:text-zinc-500 dark:placeholder:text-zinc-400"
          />
        </div>
        <p id="gs-search-hint" className="px-5 pt-2 text-xs text-zinc-500 dark:text-zinc-400">
          {t("guild.search.hint")}
        </p>
        <p role="status" aria-live="polite" className="px-5 py-1 text-xs font-medium text-zinc-600 dark:text-zinc-300">
          {status}
        </p>
        <div className="min-h-0 flex-1 overflow-y-auto pb-2">
          {!enabled ? (
            <div className="p-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
              <h3 className="font-semibold text-zinc-700 dark:text-zinc-200">{t("guild.search.disabled.title")}</h3>
              <p className="mt-1">{t("guild.search.disabled.body")}</p>
            </div>
          ) : results === null ? (
            <p className="p-6 text-center text-sm text-zinc-500 dark:text-zinc-400">{t("guild.search.empty")}</p>
          ) : (
            <ul>
              {results.map((m) => {
                const u = users[m.authorId];
                const ch = ctx.channelName(m.channelId);
                return (
                  <li key={`${m.channelId}:${m.id}`}>
                    <button
                      type="button"
                      onClick={() => pick(m)}
                      className="flex min-h-11 w-full flex-col gap-0.5 px-5 py-2 text-start hover:bg-zinc-100 focus-visible:bg-zinc-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-500 dark:hover:bg-zinc-800 dark:focus-visible:bg-zinc-800"
                    >
                      <span className="flex flex-wrap items-baseline gap-x-2 text-xs text-zinc-500 dark:text-zinc-400">
                        <span className="font-semibold text-zinc-800 dark:text-zinc-100">
                          {shownName(u, t("guild.search.unknownUser"))}
                        </span>
                        <span>{ch ? t("guild.search.in", { channel: ch }) : t("guild.search.unknownChannel")}</span>
                        <time dateTime={new Date(m.createdAt).toISOString()}>{dateFmt.format(m.createdAt)}</time>
                      </span>
                      <span className="break-words text-sm">
                        {snippet(m.text, parsed.terms).map((s, i) =>
                          s.hit ? (
                            <mark key={i} className="rounded bg-yellow-200 px-0.5 text-inherit dark:bg-yellow-500/40">
                              {s.text}
                            </mark>
                          ) : (
                            <span key={i}>{s.text}</span>
                          ),
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
              {count >= MAX_RESULTS && (
                <li className="px-5 py-2 text-xs text-zinc-500 dark:text-zinc-400">
                  {t("guild.search.capped", { count: MAX_RESULTS })}
                </li>
              )}
            </ul>
          )}
        </div>
        <button onClick={onClose} className="sr-only focus:not-sr-only focus:min-h-11 focus:px-4 focus:text-sm">
          {t("guild.search.close")}
        </button>
      </div>
    </div>
  );
}

export default SearchPanel;
