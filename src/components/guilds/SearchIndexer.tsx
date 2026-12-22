import { useEffect, useRef } from "react";
import { settingsStore } from "../../lib/settingsStore";
import { useGuilds, type ShownMessage } from "../../lib/guilds/guildStore";
import { indexMessages, searchIndexEnabled, wipeSearchIndex } from "../../lib/guilds/searchIndex";

/** Renders nothing: feeds newly shown (decrypted) messages into the local search index, or erases it when turned off. */
export function SearchIndexer() {
  const guildId = useGuilds((s) => s.activeGuild);
  const messages = useGuilds((s) => s.messages);
  const seen = useRef(new WeakSet<ShownMessage>());
  const enabledNow = useRef(searchIndexEnabled());

  useEffect(() => {
    const store = settingsStore();
    const check = () => {
      const on = searchIndexEnabled();
      if (enabledNow.current && !on) void wipeSearchIndex();
      enabledNow.current = on;
    };
    return store.subscribe?.(check);
  }, []);

  useEffect(() => {
    if (!guildId || !searchIndexEnabled()) return;
    for (const [channelId, list] of Object.entries(messages)) {
      const fresh = list.filter((m) => m.text !== null && !seen.current.has(m));
      if (!fresh.length) continue;
      fresh.forEach((m) => seen.current.add(m));
      void indexMessages(
        guildId,
        channelId,
        fresh.map((m) => ({
          id: m.id,
          authorId: m.authorId,
          text: m.text as string,
          createdAt: m.createdAt,
          mentions: m.mentions,
        })),
      );
    }
  }, [guildId, messages]);

  return null;
}
