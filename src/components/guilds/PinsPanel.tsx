import { useEffect, useRef } from "react";
import { useDynamicT } from "../../i18n/core";
import { loadPins, useGuilds } from "../../lib/guilds/guildStore";
import { MessageContent } from "./MessageContent";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500";

/** Drawer listing a channel's pinned messages. Esc closes; focus moves in on open. */
export function PinsPanel({
  channelId,
  canUnpin,
  nameOf,
  onUnpin,
  onJump,
  onClose,
}: {
  channelId: string;
  canUnpin: boolean;
  nameOf: (id: string) => string;
  onUnpin: (id: number) => void;
  onJump: (id: number) => void;
  onClose: () => void;
}) {
  const t = useDynamicT();
  const loaded = useGuilds((s) => s.pins[channelId]);
  const pins = loaded ?? [];
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  useEffect(() => {
    void loadPins(channelId).catch(() => {});
  }, [channelId]);
  return (
    <aside
      aria-label={t("guild.chan.pinsTitle")}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
      className="absolute inset-y-0 end-0 z-20 flex w-full max-w-sm flex-col border-s border-zinc-200 bg-white shadow-xl dark:border-zinc-700 dark:bg-zinc-900"
    >
      <div className="flex min-h-14 items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <h3 className="flex-1 text-base font-semibold">{t("guild.chan.pinsTitle")}</h3>
        <button
          ref={close}
          type="button"
          onClick={onClose}
          className={`min-h-11 rounded-lg px-3 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${FOCUS}`}
        >
          {t("guild.chan.close")}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {loaded && pins.length === 0 && (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">{t("guild.chan.pinsEmpty")}</p>
        )}
        <ul className="space-y-3">
          {pins.map((m) => (
            <li key={m.id} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-700">
              <p className="text-sm font-semibold">{nameOf(m.authorId)}</p>
              {m.text === null ? (
                <p className="text-sm text-zinc-500 italic dark:text-zinc-400">{t("guild.chan.cantDecryptShort")}</p>
              ) : (
                <MessageContent text={m.text} />
              )}
              <div className="mt-2 -ms-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => onJump(m.id)}
                  className={`min-h-11 rounded-lg px-3 text-sm text-sky-800 hover:bg-zinc-100 dark:text-sky-300 dark:hover:bg-zinc-800 ${FOCUS}`}
                >
                  {t("guild.chan.jump")}
                </button>
                {canUnpin && (
                  <button
                    type="button"
                    onClick={() => onUnpin(m.id)}
                    className={`min-h-11 rounded-lg px-3 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${FOCUS}`}
                  >
                    {t("guild.chan.unpin")}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
