import { useCallback, useEffect, useRef, useState } from "react";
import type { BanEntry } from "../../../../shared/types/moderation";
import { formatDate, useDynamicT } from "../../../i18n/core";
import { guildApi } from "../../../lib/guilds/guildApi";
import { useGuilds } from "../../../lib/guilds/guildStore";
import { Sheet } from "../../Dialogs";
import { Spinner } from "../../ui";
import { Alert, btnPlain, useRun } from "./shared";

/** Everyone banned from this server, with the reason, and a button to lift each ban. */
export function BanList({ onClose }: { onClose: () => void }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const users = useGuilds((s) => s.users);
  const [bans, setBans] = useState<BanEntry[] | null>(null);
  const { busy, error, run } = useRun();
  const list = useRef<HTMLUListElement>(null);

  const load = useCallback(async () => {
    if (!guildId) return;
    const ok = await run(async () => setBans(await guildApi.bans(guildId)));
    if (!ok) setBans((b) => b ?? []);
  }, [guildId, run]);
  useEffect(() => void load(), [load]);

  const nameOf = (b: BanEntry) => b.username || users[b.userId]?.username || t("guild.mod.audit.unknown");
  const unban = async (b: BanEntry) => {
    if (!guildId) return;
    if (await run(() => guildApi.unban(guildId, b.userId))) {
      setBans((cur) => (cur ?? []).filter((x) => x.userId !== b.userId));
      // The row with the focused button is gone: keep focus inside the dialog, on the list.
      list.current?.focus();
    }
  };

  return (
    <Sheet title={t("guild.mod.bans.title")} onClose={onClose} wide>
      <Alert message={error} />
      {bans === null ? (
        <p role="status" className="flex items-center gap-2 py-4 text-sm text-zinc-600 dark:text-zinc-300">
          <Spinner /> {t("guild.mod.loading")}
        </p>
      ) : bans.length === 0 ? (
        <p className="py-4 text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.bans.empty")}</p>
      ) : (
        <ul
          ref={list}
          tabIndex={-1}
          aria-label={t("guild.mod.bans.title")}
          className="divide-y divide-zinc-200 outline-none dark:divide-zinc-800"
        >
          {bans.map((b) => (
            <li key={b.userId} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1 text-sm">
                <p className="truncate font-medium [overflow-wrap:anywhere]">{nameOf(b)}</p>
                <p className="text-xs text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-300">
                  {formatDate(b.createdAt)}
                  {b.reason ? ` · ${b.reason}` : ""}
                </p>
              </div>
              <button
                type="button"
                className={btnPlain}
                disabled={busy}
                aria-label={t("guild.mod.bans.unbanName", { name: nameOf(b) })}
                onClick={() => void unban(b)}
              >
                {t("guild.mod.bans.unban")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
