import { useEffect, useId, useState } from "react";
import type { ChannelInfo, GuildSummary } from "../../shared/types/guilds";
import { useDynamicT } from "../i18n/core";
import { setDeepLink } from "../lib/deepLink";
import { guildApi } from "../lib/guilds/guildApi";
import { saveGuildDraft } from "../lib/guilds/guildDraftsStore";
import { discardShare, readShare, shareDraft, type SharedItem } from "../lib/share";
import { primaryButton } from "./settings/settingsShared";
import { useDialog } from "./useDialog";

const field =
  "min-h-11 w-full rounded-xl border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-600 dark:bg-zinc-800";

/**
 * Shown after the lock screen when something was shared to Relay: pick a server and channel; the shared text lands in
 * that channel's composer as a draft and the normal send path (encryption included) does the rest.
 */
export function SharePicker({ shareId, onDone }: { shareId: string; onDone: () => void }) {
  const t = useDynamicT();
  const [item, setItem] = useState<SharedItem | null | undefined>(undefined);
  const [guilds, setGuilds] = useState<GuildSummary[]>([]);
  const [guildId, setGuildId] = useState("");
  const [channels, setChannels] = useState<ChannelInfo[]>([]);
  const [channelId, setChannelId] = useState("");
  const [error, setError] = useState(false);
  const base = useId();

  const close = () => {
    void discardShare(shareId);
    onDone();
  };
  const dialog = useDialog(close);

  useEffect(() => {
    let live = true;
    void readShare(shareId).then((r) => live && setItem(r));
    guildApi.list().then(
      (g) => {
        if (!live) return;
        setGuilds(g);
        if (g[0]) setGuildId(g[0].id);
      },
      () => live && setError(true),
    );
    return () => {
      live = false;
    };
  }, [shareId]);

  useEffect(() => {
    if (!guildId) return;
    let live = true;
    guildApi.structure(guildId).then(
      (s) => {
        if (!live) return;
        const text = s.channels.filter((c) => c.type !== "voice");
        setChannels(text);
        setChannelId(text[0]?.id ?? "");
      },
      () => live && setError(true),
    );
    return () => {
      live = false;
    };
  }, [guildId]);

  function send() {
    if (!item || !guildId || !channelId) return;
    saveGuildDraft(guildId, channelId, shareDraft(item));
    void discardShare(shareId);
    setDeepLink({ kind: "guild", guildId, channelId });
    onDone();
  }

  const text = item ? shareDraft(item) : "";
  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <div
        {...dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={base + "-t"}
        className="max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-2xl bg-white p-5 shadow-xl sm:rounded-2xl dark:bg-zinc-900"
      >
        <h2 id={base + "-t"} className="text-lg font-semibold">
          {t("pwa.share.title")}
        </h2>
        {item === null ? (
          <p role="status" className="text-sm">
            {t("pwa.share.expired")}
          </p>
        ) : (
          <>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{t("pwa.share.hint")}</p>
            {text && (
              <p className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-zinc-50 p-3 text-sm dark:bg-zinc-800/60">
                {text}
              </p>
            )}
            {item && item.files.length > 0 && <p className="text-sm">{t("pwa.share.fileNote")}</p>}
            {guilds.length === 0 && !error && <p className="text-sm">{t("pwa.share.none")}</p>}
            {error && (
              <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                {t("pwa.share.failed")}
              </p>
            )}
            {guilds.length > 0 && (
              <div className="space-y-3">
                <label className="block text-sm font-medium">
                  {t("pwa.share.server")}
                  <select className={field + " mt-1"} value={guildId} onChange={(e) => setGuildId(e.target.value)}>
                    {guilds.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm font-medium">
                  {t("pwa.share.channel")}
                  <select className={field + " mt-1"} value={channelId} onChange={(e) => setChannelId(e.target.value)}>
                    {channels.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={close}
            className="min-h-11 rounded-xl px-4 text-sm font-semibold hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:hover:bg-zinc-800"
          >
            {t("pwa.share.cancel")}
          </button>
          {item && (
            <button type="button" onClick={send} disabled={!channelId || !text} className={primaryButton}>
              {t("pwa.share.send")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
