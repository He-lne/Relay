import { useEffect, useId, useRef, useState } from "react";
import type { ChannelInfo, GuildSummary } from "../../shared/types/guilds";
import { useDynamicT } from "../i18n/core";
import { setDeepLink } from "../lib/deepLink";
import { guildApi } from "../lib/guilds/guildApi";
import { saveGuildDraft } from "../lib/guilds/guildDraftsStore";
import { discardShare, readShare, shareDraft, type SharedItem } from "../lib/share";
import { primaryButton } from "./settings/settingsShared";
import { useDialog } from "./useDialog";

const field =
  "min-h-11 w-full rounded-xl border border-zinc-300 bg-white px-3 text-sm disabled:opacity-50 dark:border-zinc-600 dark:bg-zinc-800";
const quiet =
  "min-h-11 rounded-xl px-4 text-sm font-semibold hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:hover:bg-zinc-800";

type Load = "loading" | "ready" | "error";

/**
 * Shown after the lock screen when something was shared to Relay: pick a server and channel; the shared text lands in
 * that channel's composer as a draft and the normal send path (encryption included) does the rest.
 */
export function SharePicker({ shareId, onDone }: { shareId: string; onDone: () => void }) {
  const t = useDynamicT();
  const [item, setItem] = useState<SharedItem | null | undefined>(undefined);
  const [guilds, setGuilds] = useState<GuildSummary[]>([]);
  const [guildsLoad, setGuildsLoad] = useState<Load>("loading");
  const [guildId, setGuildId] = useState("");
  const [channels, setChannels] = useState<ChannelInfo[]>([]);
  const [channelsLoad, setChannelsLoad] = useState<Load>("loading");
  const [channelId, setChannelId] = useState("");
  const [attempt, setAttempt] = useState(0);
  const base = useId();
  const title = useRef<HTMLHeadingElement>(null);

  const close = () => {
    void discardShare(shareId);
    onDone();
  };
  const dialog = useDialog(close);
  // Start on the title, not on Cancel: the first thing read is what this is, and nothing is one keypress from discarding.
  useEffect(() => title.current?.focus({ preventScroll: true }), []);

  useEffect(() => {
    let live = true;
    void readShare(shareId).then((r) => live && setItem(r));
    return () => {
      live = false;
    };
  }, [shareId]);

  useEffect(() => {
    let live = true;
    setGuildsLoad("loading");
    guildApi.list().then(
      (g) => {
        if (!live) return;
        setGuilds(g);
        setGuildId((cur) => (g.some((x) => x.id === cur) ? cur : (g[0]?.id ?? "")));
        setGuildsLoad("ready");
      },
      () => live && setGuildsLoad("error"),
    );
    return () => {
      live = false;
    };
  }, [attempt]);

  // A new server clears the old server's channels at once, so Continue can never pair them.
  useEffect(() => {
    setChannels([]);
    setChannelId("");
    if (!guildId) return;
    let live = true;
    setChannelsLoad("loading");
    guildApi.structure(guildId).then(
      (s) => {
        if (!live) return;
        const text = s.channels.filter((c) => c.type !== "voice");
        setChannels(text);
        setChannelId(text[0]?.id ?? "");
        setChannelsLoad("ready");
      },
      () => live && setChannelsLoad("error"),
    );
    return () => {
      live = false;
    };
  }, [guildId, attempt]);

  function send() {
    if (!item || !guildId || !channelId || channelsLoad !== "ready") return;
    saveGuildDraft(guildId, channelId, shareDraft(item));
    void discardShare(shareId);
    setDeepLink({ kind: "guild", guildId, channelId });
    onDone();
  }

  const text = item ? shareDraft(item) : "";
  const failed = guildsLoad === "error" || channelsLoad === "error";
  const noChannels = guildsLoad === "ready" && guildId && channelsLoad === "ready" && channels.length === 0;
  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <div
        {...dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={base + "-t"}
        aria-busy={guildsLoad === "loading" || channelsLoad === "loading"}
        className="max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl outline-none sm:rounded-2xl dark:bg-zinc-900"
      >
        <h2 id={base + "-t"} ref={title} tabIndex={-1} className="text-lg font-semibold outline-none">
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
              <div
                role="region"
                tabIndex={0}
                aria-label={t("pwa.share.previewLabel")}
                className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-zinc-50 p-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:bg-zinc-800/60"
              >
                {text}
              </div>
            )}
            {item && item.files.length > 0 && <p className="text-sm">{t("pwa.share.fileNote")}</p>}
            {guildsLoad === "loading" && (
              <p role="status" className="text-sm text-zinc-600 dark:text-zinc-400">
                {t("pwa.share.loading")}
              </p>
            )}
            {guildsLoad === "ready" && guilds.length === 0 && <p className="text-sm">{t("pwa.share.none")}</p>}
            {failed && (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-700 dark:text-red-300">
                <span className="min-w-0 flex-1">{t("pwa.share.loadFailed")}</span>
                <button type="button" onClick={() => setAttempt((n) => n + 1)} className={quiet}>
                  {t("pwa.share.retry")}
                </button>
              </div>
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
                  <select
                    className={field + " mt-1"}
                    value={channelId}
                    disabled={channelsLoad !== "ready" || channels.length === 0}
                    onChange={(e) => setChannelId(e.target.value)}
                  >
                    {channels.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                {noChannels && (
                  <p role="status" className="text-sm text-zinc-600 dark:text-zinc-400">
                    {t("pwa.share.noChannels")}
                  </p>
                )}
              </div>
            )}
          </>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close} className={quiet}>
            {t("pwa.share.cancel")}
          </button>
          {item && (
            <button
              type="button"
              onClick={send}
              disabled={!channelId || !text || channelsLoad !== "ready"}
              className={primaryButton}
            >
              {t("pwa.share.send")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
