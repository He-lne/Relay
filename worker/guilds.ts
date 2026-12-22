import { HttpError, json } from "./http";
import { rateLimit, requireUser } from "./auth";
import { GUILD_ERROR, MEDIA_LIMITS } from "./guild";
import type { Env } from "./env";
import { int, object, optional, readBody, string } from "./schema";

const ID = "([0-9a-f-]{36})";
const NUM = "([0-9]{1,15})";

const guildStub = (env: Env, id: string) => env.GUILD.get(env.GUILD.idFromName(id));

/** Membership is a hot read (every request); positive answers are cached in the isolate for 15 s (a removed member loses access within that window; other isolates keep their own entry). */
const memberCache = new Map<string, number>();
const MEMBER_TTL = 15_000;
export const forgetMember = (guildId: string, userId: string) => memberCache.delete(`${guildId}:${userId}`);

/** The Worker's check before any Durable Object is touched. 404 when the person is not in the guild. */
async function requireMember(env: Env, guildId: string, userId: string): Promise<void> {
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

async function requireOwner(env: Env, guildId: string, userId: string): Promise<void> {
  await requireMember(env, guildId, userId);
  const g = await env.DB.prepare("SELECT owner_id FROM guilds WHERE id = ?1")
    .bind(guildId)
    .first<{ owner_id: string }>();
  if (!g) throw new HttpError(404, "Not found.");
  if (g.owner_id !== userId) throw new HttpError(403, "Only the server owner can do that.");
}

/** Unwraps the Guild's error marker (see GUILD_ERROR in guild.ts) into an HttpError. */
async function call<T>(fn: () => Promise<T> | T): Promise<T> {
  const result = (await fn()) as unknown;
  const err = (result as Record<string, unknown> | null)?.[GUILD_ERROR];
  if (Array.isArray(err)) throw new HttpError(err[0] as number, err[1] as string);
  return result as T;
}

const createGuildBody = object({ name: string(40, { min: 1 }) });
const nameBody = object({ name: string(40, { min: 1 }) });
const memberBody = object({ username: string(64, { min: 1 }) });
const sendBody = object({
  body: string(32_100, { raw: true, min: 1 }),
  replyTo: optional(int(1, Number.MAX_SAFE_INTEGER)),
});
const editBody = object({ body: string(32_100, { raw: true, min: 1 }) });
const reactBody = object({ emoji: string(16, { min: 1 }) });
const reserveBody = object({ size: int(1, MEDIA_LIMITS.fileBytes * 2), chunks: int(1, 100) });
const readBody_ = object({ messageId: int(1, Number.MAX_SAFE_INTEGER) });

export async function routeGuilds(request: Request, env: Env, url: URL): Promise<Response | null> {
  const p = url.pathname;
  const m = request.method;
  let match: RegExpMatchArray | null;
  if (!p.startsWith("/api/guilds")) return null;
  const me = await requireUser(request, env);

  if (p === "/api/guilds" && m === "GET") {
    const rows = await env.DB.prepare(
      `SELECT g.id, g.name, g.owner_id AS ownerId FROM guilds g JOIN guild_members gm ON gm.guild_id = g.id
        WHERE gm.user_id = ?1 ORDER BY g.created_at`,
    )
      .bind(me.id)
      .all();
    return json({ guilds: rows.results });
  }
  if (p === "/api/guilds" && m === "POST") {
    const body = await readBody(request, createGuildBody);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM guilds WHERE owner_id = ?1")
      .bind(me.id)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= 10) throw new HttpError(400, "You own the maximum number of servers.");
    const joined = await env.DB.prepare("SELECT COUNT(*) AS n FROM guild_members WHERE user_id = ?1")
      .bind(me.id)
      .first<{ n: number }>();
    if ((joined?.n ?? 0) >= MAX_GUILDS_PER_USER) throw new HttpError(400, "You are in the maximum number of servers.");
    await rateLimit(env, `guild-create:${me.id}`, 10, 60 * 60_000);
    const id = crypto.randomUUID();
    const now = Date.now();
    await call(() => guildStub(env, id).init(id, "general"));
    await env.DB.batch([
      env.DB.prepare("INSERT INTO guilds (id, name, owner_id, created_at) VALUES (?1, ?2, ?3, ?4)").bind(
        id,
        body.name,
        me.id,
        now,
      ),
      env.DB.prepare("INSERT INTO guild_members (guild_id, user_id, joined_at) VALUES (?1, ?2, ?3)").bind(
        id,
        me.id,
        now,
      ),
    ]);
    return json({ guild: { id, name: body.name, ownerId: me.id } }, 201);
  }

  if (!(match = p.match(new RegExp(`^/api/guilds/${ID}(/.*)?$`)))) throw new HttpError(404, "Not found.");
  const guildId = match[1];
  const rest = match[2] ?? "";

  if (rest === "/members" && m === "POST") {
    await requireOwner(env, guildId, me.id);
    await rateLimit(env, `guild-add:${me.id}`, 30, 15 * 60_000);
    const body = await readBody(request, memberBody);
    const user = await env.DB.prepare("SELECT id FROM users WHERE username = ?1")
      .bind(body.username)
      .first<{ id: string }>();
    if (!user) throw new HttpError(404, "No one has that username.");
    const there = await env.DB.prepare("SELECT COUNT(*) AS n FROM guild_members WHERE user_id = ?1")
      .bind(user.id)
      .first<{ n: number }>();
    if ((there?.n ?? 0) >= MAX_GUILDS_PER_USER)
      throw new HttpError(400, "That person is in the maximum number of servers.");
    await env.DB.prepare("INSERT OR IGNORE INTO guild_members (guild_id, user_id, joined_at) VALUES (?1, ?2, ?3)")
      .bind(guildId, user.id, Date.now())
      .run();
    return json({ ok: true });
  }

  if (rest === "/ws" && m === "GET") {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      throw new HttpError(426, "Expected a WebSocket upgrade.");
    if (request.headers.get("Origin") !== url.origin) return json({ error: "Cross-origin request blocked." }, 403);
    await requireMember(env, guildId, me.id);
    const forwarded = new Request(request);
    forwarded.headers.set("X-User-Id", me.id);
    return guildStub(env, guildId).fetch(forwarded);
  }

  const media = rest.match(new RegExp(`^/media(?:/${ID}(?:/(complete|[0-9]{1,3}))?)?$`));
  if (media) {
    await requireMember(env, guildId, me.id);
    const stub = guildStub(env, guildId);
    const [, uploadId, part] = media;
    if (!uploadId && m === "POST") {
      await rateLimit(env, `media-init:${me.id}`, 60, 15 * 60_000);
      const body = await readBody(request, reserveBody);
      return json({ uploadId: await call(() => stub.reserveUpload(me.id, body.size, body.chunks)) }, 201);
    }
    if (uploadId && part === "complete" && m === "POST") {
      await call(() => stub.completeUpload(guildId, me.id, uploadId));
      return json({ ok: true });
    }
    if (uploadId && part && m === "PUT") {
      const n = Number(part);
      const length = Number(request.headers.get("Content-Length"));
      if (!Number.isInteger(length) || length < 1) throw new HttpError(411, "Content-Length is required.");
      if (length > MEDIA_LIMITS.chunkBytes + 16) throw new HttpError(413, "That chunk is too large.");
      const maxBytes = await call(async () => stub.chunkAllowed(me.id, uploadId, n));
      if (length > maxBytes) throw new HttpError(413, "That chunk is larger than the upload you reserved.");
      if (!request.body) throw new HttpError(400, "Empty chunk.");
      const key = `${guildId}/${uploadId}/${n}`;
      await env.MEDIA.put(key, request.body);
      // The upload may have been finished or removed while the bytes streamed in: then the object must not stay.
      if (!(await call(async () => stub.stillWritable(uploadId)))) {
        await env.MEDIA.delete(key);
        throw new HttpError(404, "Not found.");
      }
      return json({ ok: true });
    }
    if (uploadId && part && m === "GET") {
      const key = await call(async () => stub.readableKey(guildId, uploadId, Number(part)));
      const obj = await env.MEDIA.get(key);
      if (!obj) throw new HttpError(404, "Not found.");
      return new Response(obj.body, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": "attachment",
          "Cache-Control": "private, max-age=3600, immutable",
        },
      });
    }
    if (uploadId && !part && m === "DELETE") {
      await call(() => stub.deleteUpload(guildId, me.id, uploadId));
      return json({ ok: true });
    }
    throw new HttpError(404, "Not found.");
  }

  if (rest === "/channels") {
    if (m === "GET") {
      await requireMember(env, guildId, me.id);
      return json({ channels: await call(() => guildStub(env, guildId).listChannels(me.id)) });
    }
    if (m === "POST") {
      await requireOwner(env, guildId, me.id);
      const body = await readBody(request, nameBody);
      return json({ channel: await call(() => guildStub(env, guildId).createChannel(body.name)) }, 201);
    }
  }

  const ch = rest.match(new RegExp(`^/channels/${ID}(/.*)$`));
  if (ch) {
    const channelId = ch[1];
    const sub = ch[2];
    await requireMember(env, guildId, me.id);
    const stub = guildStub(env, guildId);

    if (sub === "/messages" && m === "GET") {
      const before = url.searchParams.get("before");
      const limit = Number(url.searchParams.get("limit") ?? 50);
      return json({
        messages: await call(() =>
          stub.list(
            channelId,
            before && /^\d{1,15}$/.test(before) ? Number(before) : null,
            Number.isFinite(limit) ? limit : 50,
          ),
        ),
      });
    }
    if (sub === "/messages" && m === "POST") {
      const body = await readBody(request, sendBody, 33_000);
      return json({ message: await call(() => stub.send(me.id, channelId, body.body, body.replyTo ?? null)) }, 201);
    }
    if (sub === "/read" && m === "POST") {
      const body = await readBody(request, readBody_);
      return json({ lastReadId: await call(() => stub.markRead(me.id, channelId, body.messageId)) });
    }
    const one = sub.match(new RegExp(`^/messages/${NUM}(/reactions)?$`));
    if (one) {
      const id = Number(one[1]);
      if (one[2] && m === "POST") {
        const body = await readBody(request, reactBody);
        return json({ reactions: await call(() => stub.react(me.id, channelId, id, body.emoji)) });
      }
      if (!one[2] && m === "PATCH") {
        const body = await readBody(request, editBody, 33_000);
        return json({ message: await call(() => stub.edit(me.id, channelId, id, body.body)) });
      }
      if (!one[2] && m === "DELETE") {
        await call(() => stub.remove(me.id, channelId, id));
        return json({ ok: true });
      }
    }
  }
  throw new HttpError(404, "Not found.");
}

/** Most servers one person can be in. Keeps account deletion and export within the 50-subrequest limit (one DO call per server plus a single D1 batch). */
export const MAX_GUILDS_PER_USER = 12;

/**
 * Account deletion (and admin removal): hand each owned server to its longest-standing other member, or delete it
 * when nobody else is left; in every server the person's messages stay but are anonymized (one write each).
 */
export async function leaveAllGuilds(env: Env, userId: string): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT g.id, g.owner_id AS ownerId,
            (SELECT user_id FROM guild_members WHERE guild_id = g.id AND user_id != ?1 ORDER BY joined_at LIMIT 1) AS nextOwner
       FROM guilds g JOIN guild_members gm ON gm.guild_id = g.id WHERE gm.user_id = ?1 LIMIT ?2`,
  )
    .bind(userId, MAX_GUILDS_PER_USER)
    .all<{ id: string; ownerId: string; nextOwner: string | null }>();
  const statements: D1PreparedStatement[] = [];
  for (const g of results) {
    const stub = guildStub(env, g.id);
    if (!g.nextOwner) {
      await call(() => stub.destroy(g.id));
      statements.push(env.DB.prepare("DELETE FROM guilds WHERE id = ?1").bind(g.id));
    } else {
      await call(() => stub.anonymize(g.id, userId));
      if (g.ownerId === userId) {
        statements.push(env.DB.prepare("UPDATE guilds SET owner_id = ?1 WHERE id = ?2").bind(g.nextOwner, g.id));
      }
      statements.push(
        env.DB.prepare("DELETE FROM guild_members WHERE guild_id = ?1 AND user_id = ?2").bind(g.id, userId),
      );
    }
    forgetMember(g.id, userId);
  }
  if (statements.length) await env.DB.batch(statements);
}

/** The person's own ciphertext messages in every server they are in, for "download my data". */
export async function exportGuilds(env: Env, userId: string) {
  const { results } = await env.DB.prepare(
    `SELECT g.id, g.name FROM guilds g JOIN guild_members gm ON gm.guild_id = g.id WHERE gm.user_id = ?1 LIMIT ?2`,
  )
    .bind(userId, MAX_GUILDS_PER_USER)
    .all<{ id: string; name: string }>();
  const out = [];
  for (const g of results) {
    const { messages } = await call(() => guildStub(env, g.id).exportFor(userId));
    out.push({
      id: g.id,
      name: g.name,
      messages: messages.map((m) => ({
        id: m.id,
        channelId: m.channelId,
        sentAt: new Date(m.createdAt).toISOString(),
        text: "[end-to-end encrypted]",
        ciphertext: m.body,
      })),
    });
  }
  return out;
}
