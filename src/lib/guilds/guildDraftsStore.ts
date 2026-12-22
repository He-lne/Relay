/** Pure localStorage part of per-channel drafts (no React, no store) so App can import clearGuildDrafts cheaply. */
const KEY = "relay:guild-drafts:v1";
const MAX = 4000;
const DELAY = 400;

type Store = Record<string, string>;
const slot = (guildId: string, channelId: string) => `${guildId}:${channelId}`;

function read(): Store {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export function loadGuildDraft(guildId: string, channelId: string): string {
  const v = read()[slot(guildId, channelId)];
  return typeof v === "string" ? v : "";
}

export function saveGuildDraft(guildId: string, channelId: string, text: string): void {
  const all = read();
  const k = slot(guildId, channelId);
  if (text.trim()) all[k] = text.slice(0, MAX);
  else delete all[k];
  try {
    if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all));
    else localStorage.removeItem(KEY);
  } catch {
    // storage full or blocked: the draft lives until reload
  }
}

export const clearGuildDraft = (guildId: string, channelId: string) => saveGuildDraft(guildId, channelId, "");

/** Called on logout. */
export function clearGuildDrafts(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}

/** Debounced writer for one slot; `flush` writes pending text now. Exposed for tests. */
export function createDraftSaver(guildId: string, channelId: string, delay = DELAY) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: string | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (pending !== null) saveGuildDraft(guildId, channelId, pending);
    pending = null;
  };
  return {
    set(text: string) {
      pending = text;
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },
    flush,
  };
}
