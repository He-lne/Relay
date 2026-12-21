import type { LobbyEvent } from "../../shared/types";

/**
 * The chat list is never polled. It is re-fetched only when the server says it changed
 * ("rooms-changed") and when the Lobby socket (re)connects, which catches up on anything missed.
 */
export function shouldRefreshRooms(event: LobbyEvent | { type: "connected" }): boolean {
  return event.type === "connected" || event.type === "rooms-changed";
}
