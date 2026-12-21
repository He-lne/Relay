import { type MediaMeta, type Message, type MessageKind } from "../../../shared/types";
import { type UiMessage } from "./MessageBubble";

export const GROUP_WINDOW_MS = 5 * 60 * 1000;

export const TYPING_EXPIRE_MS = 5000;

function byTime(a: Message, b: Message) {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
}

/** Merge server messages into the list by id, replacing optimistic copies and keeping their local previews. */
export function merge(prev: UiMessage[], incoming: Message[]): UiMessage[] {
  const map = new Map(prev.map((m) => [m.id, m]));
  for (const m of incoming) {
    const optimistic = m.clientId ? map.get(m.clientId) : undefined;
    if (m.clientId) map.delete(m.clientId);
    const existing = map.get(m.id);
    map.set(m.id, {
      ...m,
      // Keep the original client id so the React key (and the rendered bubble) stays the same.
      clientId: m.clientId ?? existing?.clientId,
      localUrl: optimistic?.localUrl ?? existing?.localUrl,
    });
  }
  return [...map.values()].sort(byTime);
}

/** Replaces the visible window (after a jump), keeping messages still being sent. */
export function replaceWindow(prev: UiMessage[], incoming: Message[]): UiMessage[] {
  return merge(
    prev.filter((m) => m.status),
    incoming,
  );
}

export interface Outgoing {
  kind: MessageKind;
  body: string;
  replyToId?: string;
  blob?: Blob;
  name?: string;
  meta?: Pick<MediaMeta, "width" | "height" | "duration" | "waveform" | "viewOnce" | "poll">;
  mediaId?: string;
  /** No alerts or sounds for the people receiving it. */
  silent?: boolean;
  /** Upload in flight (don't start a second one on reconnect). */
  uploading?: boolean;
  /** Actually handed to an open socket (never re-sent automatically, to avoid duplicates). */
  sent?: boolean;
  /** Gives up and shows "Not sent" if the connection doesn't come back in time. */
  giveUp?: number;
}

export const OFFLINE_GRACE_MS = 20_000;
