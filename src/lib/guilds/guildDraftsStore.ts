/** Pure localStorage part of per-channel drafts (no React, no store) so App can import clearGuildDrafts cheaply. */
const KEY = "relay:guild-drafts:v1";
const MAX = 4000;
const DELAY = 400;

type Store = Record<string, string>;
/**
 * With an app passcode (a seal key is in memory) drafts are never written to disk: plaintext in localStorage would
 * defeat the lock. They live here until the tab closes. Without a passcode they persist as before (documented).
 */
const memory: Store = {};
let sealed = false;
/** Called by the seal module when the passcode key appears or goes away (kept apart so the initial JS stays small). */
export const setDraftsSealed = (v: boolean): void => {
  sealed = v;
};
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
  const v = memory[slot(guildId, channelId)] ?? read()[slot(guildId, channelId)];
  return typeof v === "string" ? v : "";
}

export function saveGuildDraft(guildId: string, channelId: string, text: string): void {
  const k = slot(guildId, channelId);
  if (sealed) {
    if (text.trim()) memory[k] = text.slice(0, MAX);
    else delete memory[k];
    // Anything saved before the passcode existed is removed from disk now.
    wipeDisk();
    return;
  }
  delete memory[k];
  const all = read();
  if (text.trim()) all[k] = text.slice(0, MAX);
  else delete all[k];
  try {
    if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all));
    else localStorage.removeItem(KEY);
  } catch {
    // storage full or blocked: the draft lives until reload
  }
}

/** Called on logout. */
export function clearGuildDrafts(): void {
  for (const k of Object.keys(memory)) delete memory[k];
  wipeDisk();
}

function wipeDisk(): void {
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
