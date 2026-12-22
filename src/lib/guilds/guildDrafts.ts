import { useCallback, useEffect, useRef, useState } from "react";
import { createDraftSaver, loadGuildDraft } from "./guildDraftsStore";
import { useGuilds } from "./guildStore";

export * from "./guildDraftsStore";

/**
 * Unsent text per server channel, kept in this browser only (key: guildId + channelId), cleared on logout.
 *
 * For the composer: `const [draft, setDraft] = useChannelDraft(channelId);` use `draft` as the initial/controlled
 * value when the channel opens, call `setDraft(text)` on every change (writes are debounced, and flushed when the
 * channel changes or the component unmounts) and `setDraft("")` after a successful send.
 */

/** [draft loaded for this channel, setter]. The draft is read once per channel; the setter saves debounced. */
export function useChannelDraft(channelId: string | null): [string, (text: string) => void] {
  const guildId = useGuilds((s) => s.activeGuild);
  const [draft, setLocal] = useState("");
  const saver = useRef<ReturnType<typeof createDraftSaver> | null>(null);

  useEffect(() => {
    if (!guildId || !channelId) {
      saver.current = null;
      setLocal("");
      return;
    }
    setLocal(loadGuildDraft(guildId, channelId));
    const s = createDraftSaver(guildId, channelId);
    saver.current = s;
    return () => {
      s.flush();
      if (saver.current === s) saver.current = null;
    };
  }, [guildId, channelId]);

  const set = useCallback((text: string) => {
    setLocal(text);
    saver.current?.set(text);
  }, []);
  return [draft, set];
}
