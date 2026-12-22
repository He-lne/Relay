import { useSyncExternalStore } from "react";

export interface OpenCard {
  userId: string;
  rect: { left: number; right: number; top: number; bottom: number } | null;
  opener: HTMLElement | null;
}

let current: OpenCard | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Opens the profile card for a member next to `el` (member rows and message author names call this). */
export function openProfileCard(userId: string, el?: HTMLElement | null): void {
  const r = el?.getBoundingClientRect();
  current = {
    userId,
    rect: r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null,
    opener: el ?? null,
  };
  emit();
}

/** Closes the card (the card itself puts focus back on the opener when it unmounts). */
export function closeProfileCard(): void {
  current = null;
  emit();
}

export const useProfileCard = (): OpenCard | null =>
  useSyncExternalStore(
    (cb) => (listeners.add(cb), () => void listeners.delete(cb)),
    () => current,
  );
