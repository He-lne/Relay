import { type Room } from "../../../shared/types";

export type Folder = "all" | "unread" | "personal" | "groups" | "secret";

export const iconButton =
  "rounded-lg p-2 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100";

export const MUTE_OPTIONS: [string, number][] = [
  ["For 1 hour", 60 * 60 * 1000],
  ["For 8 hours", 8 * 60 * 60 * 1000],
  ["For 1 day", 24 * 60 * 60 * 1000],
  ["For 1 week", 7 * 24 * 60 * 60 * 1000],
];

export function isIncomingRequest(r: Room, meId: string) {
  return r.status === "pending" && r.requestedBy !== meId && !r.secret;
}

/** Pinned chats first, then most recent activity. */
export function byListOrder(a: Room, b: Room) {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return (b.lastMessage?.createdAt ?? b.createdAt) - (a.lastMessage?.createdAt ?? a.createdAt);
}
