import { rateLimit, type SessionUser } from "./auth";
import type { Env } from "./env";
import { HttpError, json } from "./http";
import { bool, int, object, optional, readBody } from "./schema";
import { call, guildStub } from "./guilds-core";
import { INVITE_LIMITS } from "../shared/moderation";

/**
 * Invite management (Phase 8g): list with creator and uses, create, revoke by the creator or a holder of
 * `manageInvites`, revoke all, and the pause switch. Invites live in D1 (they are looked up by code before anyone is
 * a member); the Guild only gets an audit row afterwards. Every query is scoped by guild id, so a code from another
 * server can never be listed or revoked here.
 */
const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => ALPHABET[b % ALPHABET.length]).join("");

const inviteBody = object({ maxUses: optional(int(1, 100)), expiresInHours: optional(int(1, 720)) });
const pauseBody = object({ paused: bool() });
const CODE_RE = /^\/invites\/([A-Za-z0-9]{10})$/;

export const isInviteRoute = (rest: string, m: string): boolean =>
  (rest === "/invites" && (m === "GET" || m === "POST")) ||
  (rest === "/invites/revoke-all" && m === "POST") ||
  (rest === "/invites/pause" && m === "PUT") ||
  (CODE_RE.test(rest) && m === "DELETE");

type Stub = ReturnType<typeof guildStub>;

/** True when the caller holds manageInvites (owner and admins included). */
async function manages(stub: Stub, userId: string): Promise<boolean> {
  try {
    await call(() => stub.authorize(userId, "manageInvites"));
    return true;
  } catch (e) {
    if (e instanceof HttpError && e.status === 403) return false;
    throw e;
  }
}

/** The caller is already known to be a member (the router checked). */
export async function routeInvites(
  request: Request,
  env: Env,
  me: SessionUser,
  guildId: string,
  rest: string,
): Promise<Response> {
  const m = request.method;
  const stub = guildStub(env, guildId);
  const audit = (action: string, target: string | null, meta: Record<string, string | number>) =>
    call(() => stub.recordInvite(me.id, action as "invite.create", target, meta));

  if (rest === "/invites" && m === "GET") {
    const manager = await manages(stub, me.id);
    if (!manager) await call(() => stub.authorize(me.id, "invite"));
    const [list, state] = await env.DB.batch([
      env.DB.prepare(
        `SELECT i.code, i.created_by AS createdBy, u.username AS creator, i.expires_at AS expiresAt,
                i.max_uses AS maxUses, i.uses
           FROM guild_invites i LEFT JOIN users u ON u.id = i.created_by
          WHERE i.guild_id = ?1 AND i.expires_at > ?2 AND (?3 = 1 OR i.created_by = ?4)
          ORDER BY i.created_at DESC LIMIT ?5`,
      ).bind(guildId, Date.now(), manager ? 1 : 0, me.id, INVITE_LIMITS.perGuild),
      env.DB.prepare("SELECT invites_paused AS paused FROM guilds WHERE id = ?1").bind(guildId),
    ]);
    const paused = (state.results[0] as { paused: number } | undefined)?.paused === 1;
    return json({ invites: list.results, paused, canManage: manager });
  }

  if (rest === "/invites" && m === "POST") {
    await call(() => stub.authorize(me.id, "invite"));
    await rateLimit(env, `guild-invite-create:${me.id}`, 20, 60 * 60_000);
    const b = await readBody(request, inviteBody);
    const now = Date.now();
    const counts = await env.DB.prepare(
      `SELECT (SELECT invites_paused FROM guilds WHERE id = ?1) AS paused,
              (SELECT COUNT(*) FROM guild_invites WHERE guild_id = ?1 AND expires_at > ?2 AND uses < max_uses) AS live,
              (SELECT COUNT(*) FROM guild_invites WHERE guild_id = ?1 AND created_by = ?3 AND expires_at > ?2 AND uses < max_uses) AS mine`,
    )
      .bind(guildId, now, me.id)
      .first<{ paused: number; live: number; mine: number }>();
    if (counts?.paused === 1) throw new HttpError(409, "Invites are paused for this server.", "invites_paused");
    if ((counts?.live ?? 0) >= INVITE_LIMITS.perGuild)
      throw new HttpError(400, "This server has too many open invites. Revoke some first.");
    if ((counts?.mine ?? 0) >= INVITE_LIMITS.perMember)
      throw new HttpError(400, `You already have ${INVITE_LIMITS.perMember} open invites. Revoke one first.`);
    const code = newCode();
    const maxUses = b.maxUses ?? 25;
    const hours = b.expiresInHours ?? 168;
    const expiresAt = now + hours * 3_600_000;
    await env.DB.prepare(
      "INSERT INTO guild_invites (code, guild_id, created_by, created_at, expires_at, max_uses) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
      .bind(code, guildId, me.id, now, expiresAt, maxUses)
      .run();
    await audit("invite.create", null, { max: maxUses, hours });
    return json({ invite: { code, expiresAt, maxUses } }, 201);
  }

  if (rest === "/invites/revoke-all" && m === "POST") {
    await call(() => stub.authorize(me.id, "manageInvites"));
    const gone = await env.DB.prepare("DELETE FROM guild_invites WHERE guild_id = ?1").bind(guildId).run();
    const count = gone.meta.changes ?? 0;
    if (count > 0) await audit("invite.revoke_all", null, { count });
    return json({ revoked: count });
  }

  if (rest === "/invites/pause" && m === "PUT") {
    await call(() => stub.authorize(me.id, "manageInvites"));
    const b = await readBody(request, pauseBody, 100);
    const was = await env.DB.prepare("SELECT invites_paused AS p FROM guilds WHERE id = ?1")
      .bind(guildId)
      .first<{ p: number }>();
    if ((was?.p === 1) !== b.paused) {
      await env.DB.prepare("UPDATE guilds SET invites_paused = ?2 WHERE id = ?1")
        .bind(guildId, b.paused ? 1 : 0)
        .run();
      await audit("invites.pause", null, { on: b.paused ? 1 : 0 });
    }
    return json({ paused: b.paused });
  }

  const code = rest.match(CODE_RE);
  if (code && m === "DELETE") {
    const row = await env.DB.prepare(
      "SELECT created_by AS createdBy FROM guild_invites WHERE code = ?1 AND guild_id = ?2",
    )
      .bind(code[1], guildId)
      .first<{ createdBy: string }>();
    if (!row) return json({ ok: true }); // already gone: revoking twice is fine
    const own = row.createdBy === me.id;
    if (!own && !(await manages(stub, me.id))) throw new HttpError(403, "You can only revoke your own invites.");
    await env.DB.prepare("DELETE FROM guild_invites WHERE code = ?1 AND guild_id = ?2").bind(code[1], guildId).run();
    await audit("invite.revoke", row.createdBy, own ? { own: 1 } : {});
    return json({ ok: true });
  }
  throw new HttpError(404, "Not found.");
}
