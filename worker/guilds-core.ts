import { fromB64url } from "../shared/crypto/bytes";
import { verifySeal } from "../shared/crypto/channelKeys";
import { GUILD_ERROR, type SealInput } from "./guild";
import type { Env } from "./env";
import { HttpError } from "./http";

/** Pieces shared by the guild route files. */

export const ID = "([0-9a-f-]{36})";
export const MAX_GUILDS_PER_USER = 12;
export const MAX_MEMBERS = 100;

export const guildStub = (env: Env, id: string) => env.GUILD.get(env.GUILD.idFromName(id));

/** Membership is a hot read (every request); positive answers are cached in the isolate for 15 s (a removed member loses access within that window; other isolates keep their own entry). */
const memberCache = new Map<string, number>();
const MEMBER_TTL = 15_000;
export const forgetMember = (guildId: string, userId: string) => memberCache.delete(`${guildId}:${userId}`);

/** The Worker's check before any Durable Object is touched. 404 when the person is not in the guild. */
export async function requireMember(env: Env, guildId: string, userId: string): Promise<void> {
  const key = `${guildId}:${userId}`;
  const hit = memberCache.get(key);
  if (hit && hit > Date.now()) return;
  const row = await env.DB.prepare("SELECT 1 AS ok FROM guild_members WHERE guild_id = ?1 AND user_id = ?2")
    .bind(guildId, userId)
    .first();
  if (!row) throw new HttpError(404, "Not found.");
  if (memberCache.size > 5000) memberCache.clear();
  memberCache.set(key, Date.now() + MEMBER_TTL);
}

/** Unwraps the Guild's error marker (see GUILD_ERROR in guild.ts) into an HttpError. */
export async function call<T>(fn: () => Promise<T> | T): Promise<T> {
  const result = (await fn()) as unknown;
  const err = (result as Record<string, unknown> | null)?.[GUILD_ERROR];
  if (Array.isArray(err)) throw new HttpError(err[0] as number, err[1] as string, err[2] as string | undefined);
  return result as T;
}

/**
 * Checks every seal's signature against the uploader's registered Ed25519 key before the Guild stores it, so a
 * client (and later every reader) can trust who sealed a key. The uploader is always the caller.
 */
export async function verifiedSeals(
  env: Env,
  guildId: string,
  channelId: string,
  epoch: number,
  uploaderId: string,
  seals: readonly { recipient: string; sealed: string; sig: string }[],
): Promise<SealInput[]> {
  const row = await env.DB.prepare("SELECT ed25519 FROM user_keys WHERE user_id = ?1")
    .bind(uploaderId)
    .first<{ ed25519: string }>();
  if (!row) throw new HttpError(400, "Your account has no signing key.");
  const pub = fromB64url(row.ed25519);
  const out: SealInput[] = [];
  for (const s of seals) {
    const ok = await verifySeal(pub, s.sig, { guildId, channelId, epoch, recipientId: s.recipient, sealed: s.sealed });
    if (!ok) throw new HttpError(400, "A key has an invalid signature.");
    out.push({ recipient: s.recipient, sealed: s.sealed, uploader: uploaderId, sig: s.sig });
  }
  return out;
}
