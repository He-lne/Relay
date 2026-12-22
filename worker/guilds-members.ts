import { rateLimit, type SessionUser } from "./auth";
import type { Env } from "./env";
import { HttpError, clientIp, json } from "./http";
import { bool, int, object, optional, readBody, string, type Rule } from "./schema";
import { call, forgetMember, guildStub, ID, MAX_GUILDS_PER_USER, MAX_MEMBERS, requireMember } from "./guilds-core";
import { frag, joinFrags, sql } from "./sql";
import { cleanLine, foldName, NICKNAME_RATE, PROFILE_LIMITS } from "../shared/profile";

/** Invites, joining, leaving, kicking, banning, the member list, rules and ownership. */

const MAX_LIVE_INVITES = 50;
const INVITE_RE = /^\/api\/guilds\/invite\/([A-Za-z0-9]{10})(\/join)?$/;
const GUILD_RE = new RegExp(`^/api/guilds/${ID}(/.*)?$`);
const MEMBER_RE = new RegExp(`^/members/${ID}(?:/roles/${ID})?$`);
const NICK_RE = new RegExp(`^/members/${ID}/nickname$`);
const BAN_RE = new RegExp(`^/bans/${ID}$`);
const INVITE_CODE_RE = /^\/invites\/([A-Za-z0-9]{10})$/;

const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => ALPHABET[b % ALPHABET.length]).join("");

const inviteBody = object({ maxUses: optional(int(1, 100)), expiresInHours: optional(int(1, 720)) });
const joinBody = object({ accept: optional(bool()) });
const patchBody = object({ name: optional(string(40, { min: 1 })), rules: optional(string(1000, { raw: true })) });
const banBody = object({ userId: string(36, { pattern: /^[0-9a-f-]{36}$/ }) });
const ownerBody = banBody;
const roleToggle = object({ add: bool() });
/** {nickname: string | null}: the key is required, null clears. */
const nickBody = object({
  nickname: {
    parse: (v, path) => {
      if (v === null) return null;
      if (typeof v !== "string") throw new HttpError(400, `Invalid ${path}: expected text or null.`);
      if (v.length > PROFILE_LIMITS.nicknameMax * 4) throw new HttpError(400, "That nickname is too long.");
      return v;
    },
  } as Rule<string | null>,
});

export async function routeMembers(request: Request, env: Env, url: URL, me: SessionUser): Promise<Response | null> {
  const p = url.pathname;
  const m = request.method;

  // ---- joining with a code ----
  const inv = p.match(INVITE_RE);
  if (inv) {
    await rateLimit(env, `guild-invite-ip:${clientIp(request)}`, 60, 15 * 60_000);
    const row = await env.DB.prepare(
      `SELECT i.code, i.guild_id AS guildId, i.expires_at AS expiresAt, i.max_uses AS maxUses, i.uses,
              g.name, g.rules, (SELECT COUNT(*) FROM guild_members WHERE guild_id = g.id) AS memberCount
         FROM guild_invites i JOIN guilds g ON g.id = i.guild_id WHERE i.code = ?1`,
    )
      .bind(inv[1])
      .first<{
        code: string;
        guildId: string;
        expiresAt: number;
        maxUses: number;
        uses: number;
        name: string;
        rules: string;
        memberCount: number;
      }>();
    if (!row || row.expiresAt < Date.now() || row.uses >= row.maxUses)
      throw new HttpError(404, "This invite is not valid any more.");
    if (!inv[2] && m === "GET")
      return json({ invite: { name: row.name, rules: row.rules, memberCount: row.memberCount } });
    if (inv[2] && m === "POST") return join(request, env, me, row);
    throw new HttpError(404, "Not found.");
  }

  const match = p.match(GUILD_RE);
  if (!match) return null;
  const guildId = match[1];
  const rest = match[2] ?? "";
  const relevant =
    rest === "" ||
    rest === "/leave" ||
    rest === "/owner" ||
    rest === "/invites" ||
    rest === "/bans" ||
    rest === "/members" ||
    INVITE_CODE_RE.test(rest) ||
    BAN_RE.test(rest) ||
    NICK_RE.test(rest) ||
    MEMBER_RE.test(rest);
  if (!relevant || (rest === "" && m !== "PATCH")) return null;

  await requireMember(env, guildId, me.id);
  const stub = guildStub(env, guildId);

  if (rest === "" && m === "PATCH") {
    await call(() => stub.authorize(me.id, "manageServer"));
    const b = await readBody(request, patchBody, 6000);
    const sets = [];
    const binds: unknown[] = [];
    if (b.name !== undefined) {
      sets.push(frag("name = ?"));
      binds.push(b.name);
    }
    if (b.rules !== undefined) {
      sets.push(frag("rules = ?"));
      binds.push(b.rules);
    }
    if (sets.length) {
      await env.DB.prepare(sql`UPDATE guilds SET ${joinFrags(sets)} WHERE id = ?`)
        .bind(...binds, guildId)
        .run();
    }
    return json({ ok: true });
  }

  if (rest === "/owner" && m === "POST") {
    const b = await readBody(request, ownerBody);
    await call(() => stub.setOwner(me.id, b.userId));
    await env.DB.prepare("UPDATE guilds SET owner_id = ?1 WHERE id = ?2").bind(b.userId, guildId).run();
    return json({ ok: true });
  }

  if (rest === "/leave" && m === "POST") {
    await call(() => stub.removeMember(me.id));
    await env.DB.prepare("DELETE FROM guild_members WHERE guild_id = ?1 AND user_id = ?2").bind(guildId, me.id).run();
    forgetMember(guildId, me.id);
    return json({ ok: true });
  }

  if (rest === "/members" && m === "GET") {
    const list = await call(() => stub.members(me.id));
    const ids = list.map((x) => x.userId);
    const placeholders = ids.map((_, i) => `?${i + 1}`).join(",");
    const { results } = await env.DB.prepare(
      // placeholders are generated from the id count only; the ids themselves are bound.
      // nosemgrep: relay-sql-not-literal
      // Profile fields ride the same row (no extra query, no bio: the card fetches it). An expired status is
      // filtered here at read time and never written back.
      `SELECT u.id, u.username, u.display_name AS displayName, k.x25519, k.ed25519,
              u.pronouns, u.banner_color AS bannerColor, u.profile_accent AS profileAccent,
              CASE WHEN u.status_expires_at IS NULL OR u.status_expires_at > ?${ids.length + 1} THEN u.status_text ELSE '' END AS statusText,
              CASE WHEN u.status_expires_at IS NULL OR u.status_expires_at > ?${ids.length + 1} THEN u.status_emoji END AS statusEmoji,
              CASE WHEN u.status_expires_at > ?${ids.length + 1} THEN u.status_expires_at END AS statusExpiresAt
         FROM users u LEFT JOIN user_keys k ON k.user_id = u.id WHERE u.id IN (${placeholders})`,
    )
      .bind(...ids, Date.now())
      .all();
    return json({ members: list, users: results });
  }

  const nk = rest.match(NICK_RE);
  if (nk && m === "PATCH") return setNickname(request, env, stub, guildId, me, nk[1]);

  const mm = rest.match(MEMBER_RE);
  if (mm) {
    const [, target, roleId] = mm;
    if (roleId && m === "PUT") {
      const b = await readBody(request, roleToggle);
      return json(await call(() => stub.assignRole(me.id, target, roleId, b.add)));
    }
    if (!roleId && m === "DELETE") {
      await call(() => stub.authorize(me.id, "kick", target));
      await call(() => stub.removeMember(target));
      await env.DB.prepare("DELETE FROM guild_members WHERE guild_id = ?1 AND user_id = ?2")
        .bind(guildId, target)
        .run();
      forgetMember(guildId, target);
      return json({ rotationNeeded: true });
    }
  }

  if (rest === "/bans" && m === "POST") {
    const b = await readBody(request, banBody);
    await call(() => stub.authorize(me.id, "ban", b.userId));
    await env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO guild_bans (guild_id, user_id, banned_by, created_at) VALUES (?1, ?2, ?3, ?4)",
      ).bind(guildId, b.userId, me.id, Date.now()),
      env.DB.prepare("DELETE FROM guild_members WHERE guild_id = ?1 AND user_id = ?2").bind(guildId, b.userId),
    ]);
    await call(() => stub.removeMember(b.userId));
    forgetMember(guildId, b.userId);
    return json({ rotationNeeded: true });
  }
  if (rest === "/bans" && m === "GET") {
    await call(() => stub.authorize(me.id, "ban"));
    const { results } = await env.DB.prepare(
      `SELECT b.user_id AS userId, u.username, b.created_at AS createdAt FROM guild_bans b JOIN users u ON u.id = b.user_id WHERE b.guild_id = ?1`,
    )
      .bind(guildId)
      .all();
    return json({ bans: results });
  }
  const ban = rest.match(BAN_RE);
  if (ban && m === "DELETE") {
    await call(() => stub.authorize(me.id, "ban"));
    await env.DB.prepare("DELETE FROM guild_bans WHERE guild_id = ?1 AND user_id = ?2").bind(guildId, ban[1]).run();
    return json({ ok: true });
  }

  if (rest === "/invites" && m === "POST") {
    await call(() => stub.authorize(me.id, "invite"));
    await rateLimit(env, `guild-invite-create:${me.id}`, 20, 60 * 60_000);
    const b = await readBody(request, inviteBody);
    const live = await env.DB.prepare("SELECT COUNT(*) AS n FROM guild_invites WHERE guild_id = ?1 AND expires_at > ?2")
      .bind(guildId, Date.now())
      .first<{ n: number }>();
    if ((live?.n ?? 0) >= MAX_LIVE_INVITES)
      throw new HttpError(400, "This server has too many open invites. Revoke some first.");
    const code = newCode();
    const now = Date.now();
    const maxUses = b.maxUses ?? 25;
    const expiresAt = now + (b.expiresInHours ?? 168) * 3_600_000;
    await env.DB.prepare(
      "INSERT INTO guild_invites (code, guild_id, created_by, created_at, expires_at, max_uses) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
      .bind(code, guildId, me.id, now, expiresAt, maxUses)
      .run();
    return json({ invite: { code, expiresAt, maxUses } }, 201);
  }
  if (rest === "/invites" && m === "GET") {
    await call(() => stub.authorize(me.id, "invite"));
    const { results } = await env.DB.prepare(
      "SELECT code, created_by AS createdBy, expires_at AS expiresAt, max_uses AS maxUses, uses FROM guild_invites WHERE guild_id = ?1 AND expires_at > ?2 ORDER BY created_at DESC LIMIT 50",
    )
      .bind(guildId, Date.now())
      .all();
    return json({ invites: results });
  }
  const code = rest.match(INVITE_CODE_RE);
  if (code && m === "DELETE") {
    await call(() => stub.authorize(me.id, "invite"));
    await env.DB.prepare("DELETE FROM guild_invites WHERE code = ?1 AND guild_id = ?2").bind(code[1], guildId).run();
    return json({ ok: true });
  }
  return null;
}

type GuildStub = ReturnType<typeof guildStub>;

/**
 * PATCH /api/guilds/:id/members/:uid/nickname {nickname: string | null}.
 * Self: always (10/h). Others: manageRoles and outrank (30/h). Rejects names that collide, after Unicode folding,
 * with another member's username, display name or nickname in this server (impersonation).
 */
async function setNickname(
  request: Request,
  env: Env,
  stub: GuildStub,
  guildId: string,
  me: SessionUser,
  target: string,
): Promise<Response> {
  const self = target === me.id;
  const b = await readBody(request, nickBody, 1_000);
  if (!self) await call(() => stub.authorize(me.id, "manageRoles", target)); // cheap 403/404 before any D1 work
  const perHour = self ? NICKNAME_RATE.selfPerHour : NICKNAME_RATE.othersPerHour;
  await rateLimit(env, `guild-nick:${guildId}:${me.id}`, perHour, 60 * 60_000);

  let nickname: string | null = null;
  if (b.nickname !== null) {
    nickname = cleanLine(b.nickname);
    if (!nickname) throw new HttpError(400, "A nickname needs at least one visible character. Send null to clear it.");
    if ([...nickname].length > PROFILE_LIMITS.nicknameMax)
      throw new HttpError(400, `A nickname can be at most ${PROFILE_LIMITS.nicknameMax} characters.`);
    const folded = foldName(nickname);
    if (!folded) throw new HttpError(400, "A nickname needs at least one letter or number.");
    const list = await call(() => stub.members(me.id));
    const others = list.filter((x) => x.userId !== target);
    const ids = list.map((x) => x.userId);
    const { results } = await env.DB.prepare(
      // placeholders are generated from the id count only; the ids themselves are bound.
      // nosemgrep: relay-sql-not-literal
      `SELECT id, username, display_name AS displayName FROM users WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(",")})`,
    )
      .bind(...ids)
      .all<{ id: string; username: string; displayName: string }>();
    const taken = new Set<string>();
    const nickOf = new Map(others.map((x) => [x.userId, x.nickname]));
    for (const u of results) {
      if (u.id === target) continue;
      taken.add(foldName(u.username));
      taken.add(foldName(u.displayName));
      const n = nickOf.get(u.id);
      if (n) taken.add(foldName(n));
    }
    if (taken.has(folded)) throw new HttpError(409, "Someone in this server already uses that name.", "nickname_taken");
  }
  await call(() => stub.setNickname(me.id, target, nickname));
  return json({ nickname });
}

/** D1 is authoritative for membership; the Guild is told afterwards, and join is safe to repeat. */
async function join(
  request: Request,
  env: Env,
  me: SessionUser,
  inv: { code: string; guildId: string; rules: string; memberCount: number },
): Promise<Response> {
  const b = await readBody(request, joinBody);
  await rateLimit(env, `guild-join:${me.id}`, 20, 15 * 60_000);
  const banned = await env.DB.prepare("SELECT 1 AS x FROM guild_bans WHERE guild_id = ?1 AND user_id = ?2")
    .bind(inv.guildId, me.id)
    .first();
  if (banned) throw new HttpError(403, "You can't join this server.");
  const already = await env.DB.prepare("SELECT 1 AS x FROM guild_members WHERE guild_id = ?1 AND user_id = ?2")
    .bind(inv.guildId, me.id)
    .first();
  if (!already) {
    if (inv.rules && !b.accept) throw new HttpError(400, "Please accept the server rules first.");
    if (inv.memberCount >= MAX_MEMBERS) throw new HttpError(400, "This server is full.");
    const mine = await env.DB.prepare("SELECT COUNT(*) AS n FROM guild_members WHERE user_id = ?1")
      .bind(me.id)
      .first<{ n: number }>();
    if ((mine?.n ?? 0) >= MAX_GUILDS_PER_USER) throw new HttpError(400, "You are in the maximum number of servers.");
    const used = await env.DB.prepare(
      "UPDATE guild_invites SET uses = uses + 1 WHERE code = ?1 AND uses < max_uses AND expires_at > ?2",
    )
      .bind(inv.code, Date.now())
      .run();
    if (used.meta.changes !== 1) throw new HttpError(404, "This invite is not valid any more.");
    // The size check and the insert are one statement, so concurrent joins cannot pass the cap together.
    const added = await env.DB.prepare(
      `INSERT OR IGNORE INTO guild_members (guild_id, user_id, joined_at)
       SELECT ?1, ?2, ?3 WHERE (SELECT COUNT(*) FROM guild_members WHERE guild_id = ?1) < ?4`,
    )
      .bind(inv.guildId, me.id, Date.now(), MAX_MEMBERS)
      .run();
    if (added.meta.changes !== 1) {
      await env.DB.prepare("UPDATE guild_invites SET uses = uses - 1 WHERE code = ?1 AND uses > 0")
        .bind(inv.code)
        .run();
      throw new HttpError(400, "This server is full.");
    }
  }
  await call(() => guildStub(env, inv.guildId).addMember(me.id));
  forgetMember(inv.guildId, me.id);
  return json({ guildId: inv.guildId });
}
