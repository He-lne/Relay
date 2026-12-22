/** Which view-once messages this device has already opened. Kept per server in localStorage, newest 500 only. */
const key = (guildId: string) => `relay.once.${guildId}`;
const MAX = 500;

export function openedOnce(guildId: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(key(guildId)) ?? "[]") as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function markOpened(guildId: string, messageId: string | number): void {
  const list = [...openedOnce(guildId), String(messageId)].slice(-MAX);
  try {
    localStorage.setItem(key(guildId), JSON.stringify(list));
  } catch {
    /* storage full or blocked: the message simply stays openable */
  }
}
