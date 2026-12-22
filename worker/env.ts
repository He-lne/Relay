import type { Lobby } from "./lobby";
import type { ChatRoom } from "./room";
import type { Guild } from "./guild";

export interface Env {
  DB: D1Database;
  CHAT_ROOM: DurableObjectNamespace<ChatRoom>;
  LOBBY: DurableObjectNamespace<Lobby>;
  GUILD: DurableObjectNamespace<Guild>;
  /** Encrypted media chunks for guilds. */
  MEDIA: R2Bucket;
  /** Optional Cloudflare TURN relay for calls on restrictive networks (set with `wrangler secret put`). */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  /** Optional web push (set with `wrangler secret put`; generate with scripts/vapid-keys.mjs). */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /**
   * Cloudflare Realtime (SFU) app for voice channels (`wrangler secret put`). Without both, voice is off and
   * joining answers 503.
   */
  REALTIME_APP_ID?: string;
  REALTIME_APP_SECRET?: string;
  /** Tests only: with MODE === "test", REALTIME_BASE replaces the Cloudflare URL. Never set in production. */
  MODE?: string;
  REALTIME_BASE?: string;
  /** Login pepper (wrangler secret put PEPPER; openssl rand -base64 32). Required outside MODE=test|dev. */
  PEPPER?: string;
  /** Optional: pins the passkey relying party to this origin (wrangler var); defaults to the request host. */
  ORIGIN?: string;
  /** Contact URL sent to push services (defaults to the app's address). */
  VAPID_SUBJECT?: string;
}

/** There is one Lobby instance for the whole app (presence + sidebar updates). */
export function lobby(env: Env) {
  return env.LOBBY.get(env.LOBBY.idFromName("global"));
}

export function room(env: Env, roomId: string) {
  return env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName(roomId));
}

/** Free plan allows 50 subrequests per request; keep room for the caller's own work. */
const MAX_INVALIDATIONS = 40;

/**
 * Tells chat rooms their cached membership / rules / block / DND lookups are stale. Fan-out is
 * deduplicated, run in parallel and capped; any room past the cap fixes itself within the 60 s TTL.
 */
export async function invalidateRooms(env: Env, roomIds: Iterable<string>): Promise<void> {
  const ids = [...new Set(roomIds)];
  for (let i = 0; i < ids.length; i += MAX_INVALIDATIONS) {
    await Promise.all(
      ids.slice(i, i + MAX_INVALIDATIONS).map((id) =>
        room(env, id)
          .membersChanged()
          .catch((err: unknown) => {
            console.warn("invalidateRooms failed", err instanceof Error ? err.name : "error");
          }),
      ),
    );
  }
}

/** Every chat this person is in (one D1 read, only on rare settings or account changes). */
export async function invalidateUserRooms(env: Env, userId: string): Promise<void> {
  const { results } = await env.DB.prepare("SELECT room_id FROM room_members WHERE user_id = ?1")
    .bind(userId)
    .all<{ room_id: string }>();
  await invalidateRooms(
    env,
    results.map((r) => r.room_id),
  );
}
