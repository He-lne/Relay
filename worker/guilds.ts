import { HEX_COLOR_RE } from "../shared/types/colors";
import { HttpError, json, readJson } from "./http";
import { rateLimit, requireUser } from "./auth";
import { MEDIA_LIMITS } from "./guild";
import { bool, int, object, oneOf, optional, readBody, string, array, uuid } from "./schema";
import { CHANNEL_TYPES } from "./guild";
import type { Env } from "./env";
import { call, forgetMember, guildStub, ID, MAX_GUILDS_PER_USER, requireMember, verifiedSeals } from "./guilds-core";
import { routeMembers } from "./guilds-members";
import { routeVoice } from "./guilds-voice";
import { routeMod, optionalReason } from "./guilds-mod";
import { clearRefusals, routeIntegrations } from "./guilds-bots";
import { KEY_CHECK_RE } from "./guild-mod";

export { forgetMember, MAX_GUILDS_PER_USER };

const NUM = "([0-9]{1,15})";
const GUILD_RE = new RegExp(`^/api/guilds/${ID}(/.*)?$`);
const MEDIA_RE = new RegExp(`^/media(?:/${ID}(?:/(complete|[0-9]{1,3}))?)?$`);
const CHANNEL_RE = new RegExp(`^/channels/${ID}(/.*)?$`);
const PIN_RE = new RegExp(`^/pins/${NUM}$`);
const MESSAGE_RE = new RegExp(`^/messages/${NUM}(/reactions)?$`);
const ROLE_RE = new RegExp(`^/roles/${ID}$`);

const sealRule = object({
  recipient: uuid,
  sealed: string(4000, { raw: true, min: 1 }),
  sig: string(200, { raw: true, min: 1 }),
});
const sealsRule = array(sealRule, 100);
const keyCheckRule = optional(string(64, { pattern: KEY_CHECK_RE }));
/** A new channel or a rotation must carry its epoch's public key check (see Guild.rotate). */
const keyCheckRequired = string(64, { pattern: KEY_CHECK_RE });
const channelBody = object({
  id: uuid,
  name: string(40, { min: 1 }),
  type: oneOf(CHANNEL_TYPES),
  categoryId: optional(uuid),
  topic: optional(string(200, { raw: true })),
  isPrivate: optional(bool()),
  seals: sealsRule,
  keyCheck: keyCheckRequired,
});
const createGuildBody = object({ id: uuid, name: string(40, { min: 1 }), channel: channelBody });
const nameBody = object({ name: string(40, { min: 1 }) });
const patchChannelBody = object({
  name: optional(string(40, { min: 1 })),
  topic: optional(string(200, { raw: true })),
  categoryId: optional(uuid),
  position: optional(int(0, 1000)),
  slowMode: optional(int(0, 21600)),
  allowPlain: optional(bool()),
});
const sendBody = object({
  body: string(32_100, { raw: true, min: 1 }),
  epoch: int(1, 1_000_000),
  clientId: string(64, { min: 8 }),
  replyTo: optional(int(1, Number.MAX_SAFE_INTEGER)),
  ttl: optional(int(10, 7 * 86_400)),
  mentions: optional(object({ users: array(uuid, 10), roles: array(uuid, 5), everyone: bool() })),
});
const editBody = object({ body: string(32_100, { raw: true, min: 1 }), epoch: int(1, 1_000_000) });
const reactBody = object({ emoji: string(16, { min: 1 }) });
const reserveBody = object({ size: int(1, MEDIA_LIMITS.fileBytes * 2), chunks: int(1, 100) });
const readBody_ = object({ messageId: int(1, Number.MAX_SAFE_INTEGER) });
const roleBody = object({
  name: string(32, { min: 1 }),
  color: optional(string(7, { pattern: HEX_COLOR_RE })),
  perms: int(0, 2 ** 26),
});
const rolePatch = object({
  name: optional(string(32, { min: 1 })),
  color: optional(string(7, { pattern: HEX_COLOR_RE })),
  perms: optional(int(0, 2 ** 26)),
});
const overrideBody = object({
  kind: oneOf(["role", "user"] as const),
  target: string(36, { min: 1, pattern: /^[0-9a-f-]{36}$|^everyone$/ }),
  allow: optional(int(0, 2 ** 26)),
  deny: optional(int(0, 2 ** 26)),
  clear: optional(bool()),
});
const putKeysBody = object({ epoch: int(1, 1_000_000), seals: sealsRule, keyCheck: keyCheckRule });
const rotateBody = object({ expectedEpoch: int(1, 1_000_000), seals: sealsRule, keyCheck: keyCheckRequired });

export async function routeGuilds(request: Request, env: Env, url: URL): Promise<Response | null> {
  const p = url.pathname;
  const m = request.method;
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
    const body = await readBody(request, createGuildBody, 40_000);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM guilds WHERE owner_id = ?1")
      .bind(me.id)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= 10) throw new HttpError(400, "You own the maximum number of servers.");
    const joined = await env.DB.prepare("SELECT COUNT(*) AS n FROM guild_members WHERE user_id = ?1")
      .bind(me.id)
      .first<{ n: number }>();
    if ((joined?.n ?? 0) >= MAX_GUILDS_PER_USER) throw new HttpError(400, "You are in the maximum number of servers.");
    await rateLimit(env, `guild-create:${me.id}`, 10, 60 * 60_000);
    const id = body.id;
    const now = Date.now();
    const c = body.channel;
    const seals = await verifiedSeals(env, id, c.id, 1, me.id, c.seals);
    await call(() =>
      guildStub(env, id).init(id, me.id, {
        id: c.id,
        name: c.name,
        type: c.type,
        categoryId: null,
        topic: c.topic ?? "",
        isPrivate: false,
        seals,
        keyCheck: c.keyCheck,
      }),
    );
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

  const members = await routeMembers(request, env, url, me);
  if (members) return members;
  const voice = await routeVoice(request, env, url, me);
  if (voice) return voice;
  const mod = await routeMod(request, env, url, me);
  if (mod) return mod;
  const integrations = await routeIntegrations(request, env, url, me);
  if (integrations) return integrations;

  const match = p.match(GUILD_RE);
  if (!match) throw new HttpError(404, "Not found.");
  const guildId = match[1];
  const rest = match[2] ?? "";

  if (rest === "/ws" && m === "GET") {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      throw new HttpError(426, "Expected a WebSocket upgrade.");
    if (request.headers.get("Origin") !== url.origin) return json({ error: "Cross-origin request blocked." }, 403);
    await requireMember(env, guildId, me.id);
    const forwarded = new Request(request);
    forwarded.headers.set("X-User-Id", me.id);
    forwarded.headers.set("X-Username", me.username);
    return guildStub(env, guildId).fetch(forwarded);
  }

  await requireMember(env, guildId, me.id);
  const stub = guildStub(env, guildId);

  if (rest === "/structure" && m === "GET") return json({ structure: await call(() => stub.structure(me.id)) });

  // ---- roles ----
  if (rest === "/roles" && m === "POST") {
    const b = await readBody(request, roleBody);
    return json(
      { role: await call(() => stub.createRole(me.id, { name: b.name, color: b.color ?? null, perms: b.perms })) },
      201,
    );
  }
  const roleMatch = rest.match(ROLE_RE);
  if (roleMatch && m === "PATCH") {
    const b = await readBody(request, rolePatch);
    return json({ ok: true, ...(await call(() => stub.editRole(me.id, roleMatch[1], b))) });
  }
  if (roleMatch && m === "DELETE") {
    return json({ ok: true, ...(await call(() => stub.deleteRole(me.id, roleMatch[1]))) });
  }

  // ---- categories, channels ----
  if (rest === "/categories" && m === "POST") {
    const b = await readBody(request, nameBody);
    return json({ category: await call(() => stub.createCategory(me.id, b.name)) }, 201);
  }
  if (rest === "/channels") {
    if (m === "GET") return json({ channels: await call(() => stub.listChannels(me.id)) });
    if (m === "POST") {
      const b = await readBody(request, channelBody, 40_000);
      const seals = await verifiedSeals(env, guildId, b.id, 1, me.id, b.seals);
      const channel = await call(() =>
        stub.createChannel(me.id, {
          id: b.id,
          name: b.name,
          type: b.type,
          categoryId: b.categoryId ?? null,
          topic: b.topic ?? "",
          isPrivate: b.isPrivate ?? false,
          seals,
          keyCheck: b.keyCheck,
        }),
      );
      return json({ channel }, 201);
    }
  }

  const media = rest.match(MEDIA_RE);
  if (media) {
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

  // Mirrored notification settings (Phase 9): the server cannot read the settings blob, so the app keeps these in sync.
  if (rest === "/push-prefs" && m === "GET") return json({ prefs: await call(() => stub.getPushPrefs(me.id)) });
  if (rest === "/push-prefs" && m === "PUT") {
    const raw = await readJson<unknown>(request, 4096);
    return json({ prefs: await call(() => stub.setPushPrefs(me.id, raw)) });
  }

  const ch = rest.match(CHANNEL_RE);
  if (ch) {
    const channelId = ch[1];
    const sub = ch[2] ?? "";

    if (sub === "" && m === "PATCH") {
      const b = await readBody(request, patchChannelBody);
      await call(() => stub.editChannel(me.id, channelId, b));
      // A webhook refused with "encrypted only" is remembered for a minute; turning the flag on or off ends that here.
      if (b.allowPlain !== undefined) clearRefusals();
      return json({ ok: true });
    }
    if (sub === "" && m === "DELETE") {
      await call(() => stub.deleteChannel(me.id, channelId));
      return json({ ok: true });
    }
    if (sub === "/messages" && m === "GET") {
      const before = url.searchParams.get("before");
      const after = url.searchParams.get("after");
      if (after !== null && !/^\d{1,15}$/.test(after)) throw new HttpError(400, "Invalid cursor.");
      const limit = Number(url.searchParams.get("limit") ?? 50);
      return json({
        messages: await call(() =>
          stub.list(
            me.id,
            channelId,
            before && /^\d{1,15}$/.test(before) ? Number(before) : null,
            Number.isFinite(limit) ? limit : 50,
            after === null ? null : Number(after),
          ),
        ),
      });
    }
    if (sub === "/messages" && m === "POST") {
      const b = await readBody(request, sendBody, 33_500);
      return json(
        {
          message: await call(() =>
            stub.send(me.id, channelId, {
              body: b.body,
              epoch: b.epoch,
              clientId: b.clientId,
              ttl: b.ttl,
              replyTo: b.replyTo ?? null,
              mentions: b.mentions,
            }),
          ),
        },
        201,
      );
    }
    if (sub === "/pins" && m === "GET") return json({ messages: await call(() => stub.listPins(me.id, channelId)) });
    const pin = sub.match(PIN_RE);
    if (pin && (m === "POST" || m === "DELETE")) {
      const id = Number(pin[1]);
      if (m === "POST") await call(() => stub.pinMessage(me.id, channelId, id));
      else await call(() => stub.unpinMessage(me.id, channelId, id));
      return json({ ok: true });
    }
    if (sub === "/read" && m === "POST") {
      const b = await readBody(request, readBody_);
      return json({ lastReadId: await call(() => stub.markRead(me.id, channelId, b.messageId)) });
    }
    if (sub === "/keys" && m === "GET") return json(await call(() => stub.getKeys(me.id, channelId)));
    if (sub === "/viewers" && m === "GET") return json({ users: await call(() => stub.viewerIds(me.id, channelId)) });
    if (sub === "/keyless" && m === "GET") return json({ users: await call(() => stub.keyless(me.id, channelId)) });
    if (sub === "/keys" && m === "POST") {
      const b = await readBody(request, putKeysBody, 100_000);
      await rateLimit(env, `guild-keys:${me.id}`, 60, 15 * 60_000);
      const seals = await verifiedSeals(env, guildId, channelId, b.epoch, me.id, b.seals);
      return json({ inserted: await call(() => stub.putSeals(me.id, channelId, b.epoch, seals, b.keyCheck)) });
    }
    if (sub === "/rotate" && m === "POST") {
      const b = await readBody(request, rotateBody, 100_000);
      await rateLimit(env, `guild-rotate:${me.id}`, 30, 15 * 60_000);
      const seals = await verifiedSeals(env, guildId, channelId, b.expectedEpoch + 1, me.id, b.seals);
      return json(await call(() => stub.rotate(me.id, channelId, b.expectedEpoch, seals, b.keyCheck)));
    }
    if (sub === "/overrides" && m === "GET")
      return json({ overrides: await call(() => stub.overrides(me.id, channelId)) });
    if (sub === "/overrides" && m === "PUT") {
      const b = await readBody(request, overrideBody);
      const arg = b.clear
        ? { kind: b.kind, target: b.target, clear: true as const }
        : { kind: b.kind, target: b.target, allow: b.allow ?? 0, deny: b.deny ?? 0 };
      return json(await call(() => stub.setOverride(me.id, channelId, arg)));
    }
    const one = sub.match(MESSAGE_RE);
    if (one) {
      const id = Number(one[1]);
      if (one[2] && m === "POST") {
        const b = await readBody(request, reactBody);
        return json({ reactions: await call(() => stub.react(me.id, channelId, id, b.emoji)) });
      }
      if (!one[2] && m === "PATCH") {
        const b = await readBody(request, editBody, 33_500);
        return json({ message: await call(() => stub.edit(me.id, channelId, id, b)) });
      }
      if (!one[2] && m === "DELETE") {
        const reason = await optionalReason(request);
        await call(() => stub.remove(me.id, channelId, id, reason));
        return json({ ok: true });
      }
    }
  }
  throw new HttpError(404, "Not found.");
}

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
      await call(() => stub.anonymize(g.id, userId, g.nextOwner));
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
