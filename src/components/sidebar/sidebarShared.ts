import { type Room } from "../../../shared/types";
import type { BaseKey } from "../../i18n";

export type Folder = "all" | "unread" | "personal" | "groups" | "secret";

export const iconButton =
  "inline-flex items-center justify-center rounded-lg p-2 max-md:min-h-11 max-md:min-w-11 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100";

export const MUTE_OPTIONS: [BaseKey, number][] = [
  ["menu.mute1h", 60 * 60 * 1000],
  ["menu.mute8h", 8 * 60 * 60 * 1000],
  ["menu.mute1d", 24 * 60 * 60 * 1000],
  ["menu.mute1w", 7 * 24 * 60 * 60 * 1000],
];

export function isIncomingRequest(r: Room, meId: string) {
  return r.status === "pending" && r.requestedBy !== meId && !r.secret;
}

/** Pinned chats first, then most recent activity. */
export function byListOrder(a: Room, b: Room) {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return (b.lastMessage?.createdAt ?? b.createdAt) - (a.lastMessage?.createdAt ?? a.createdAt);
}
