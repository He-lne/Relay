/**
 * Tiny shared flag: is the person in a server voice channel right now? Kept apart from the voice store so the update
 * guard (initial JS) can read it without importing the voice code.
 */
let active = false;
const listeners = new Set<() => void>();

export const guildVoiceActive = (): boolean => active;

export function setGuildVoiceActive(v: boolean): void {
  if (v === active) return;
  active = v;
  listeners.forEach((l) => l());
}

export const onGuildVoiceChange = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
