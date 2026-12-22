import { useEffect, useRef } from "react";
import { settingsStore } from "../../lib/settingsStore";
import { useGuilds } from "../../lib/guilds/guildStore";
import { indexMessages, searchIndexEnabled, wipeSearchIndex } from "../../lib/guilds/searchIndex";

/** Renders nothing: feeds newly shown (decrypted) messages into the local search index, or erases it when turned off. */
export function SearchIndexer() {
  const guildId = useGuilds((s) => s.activeGuild);
  const messages = useGuilds((s) => s.messages);
  const seen = useRef(new Map<string, string>());
  const enabledNow = useRef(searchIndexEnabled());

  useEffect(() => {
    // Turned off while this screen was not mounted: nothing else would erase what was indexed before.
    if (!searchIndexEnabled()) void wipeSearchIndex();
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
      // Keyed by id + text: reactions and pins replace message objects without changing what is searchable.
      const fresh = list.filter((m) => m.text !== null && seen.current.get(`${channelId}:${m.id}`) !== m.text);
      if (!fresh.length) continue;
      fresh.forEach((m) => seen.current.set(`${channelId}:${m.id}`, m.text as string));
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
