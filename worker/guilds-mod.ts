import type { SessionUser } from "./auth";
import type { Env } from "./env";
import { HttpError, json, readTextCapped } from "./http";
import { call, guildStub, ID, requireMember } from "./guilds-core";
import { int, object, oneOf, optional, readBody, string, uuid, type Rule } from "./schema";
import { AutomodError, parseAutomod } from "../shared/automod";
import { AUDIT_LIMITS, NOTIFY_LEVELS } from "../shared/moderation";
import { cleanReason, MOD_LIMITS, REPORT_ACTIONS, REPORT_REASONS, REPORT_STATUSES } from "../shared/moderation";
import { forgetMember } from "./guilds-core";

/**
 * Phase 8 moderation routes (audit log, timeouts, bulk delete, reports, seal rejection) and the ban/kick helpers
 * guilds-members.ts delegates to. Every route checks guild membership in the Worker first (404), then the Guild
 * Durable Object checks the permission bit.
 */
const GUILD_RE = new RegExp(`^/api/guilds/${ID}(/.*)?$`);
const TIMEOUT_RE = new RegExp(`^/members/${ID}/timeout$`);
const BULK_RE = new RegExp(`^/channels/${ID}/messages/bulk-delete$`);
const REPORT_MSG_RE = new RegExp(`^/channels/${ID}/messages/([0-9]{1,15})/report$`);
const REJECT_RE = new RegExp(`^/channels/${ID}/keys/reject$`);
const REPORT_RE = /^\/reports\/([0-9]{1,15})$/;

/** The whole body is the automod config; its own validator rejects unknown fields and enforces every cap. */
const automodRule: Rule<ReturnType<typeof parseAutomod>> = {
  parse(v) {
    try {
      return parseAutomod(v);
    } catch (e) {
      if (e instanceof AutomodError) throw new HttpError(400, e.message);
      throw e;
    }
  },
};
const settingsBody = object({
  defaultNotifyLevel: optional(oneOf(NOTIFY_LEVELS)),
  auditRetentionDays: optional(int(AUDIT_LIMITS.retentionMin, AUDIT_LIMITS.retentionMax)),
});

const reasonRule = optional(string(400, { raw: true }));
const timeoutBody = object({
  minutes: int(MOD_LIMITS.timeoutMinMinutes, MOD_LIMITS.timeoutMaxMinutes),
  reason: reasonRule,
});
const bulkBody = object({ ids: { parse: bulkIds }, reason: reasonRule });
const reportBody = object({
  reason: oneOf(REPORT_REASONS),
  note: optional(string(MOD_LIMITS.reportNote, { raw: true })),
});
const handleBody = object({
  status: oneOf(REPORT_STATUSES.filter((s) => s !== "open") as ["resolved", "dismissed"]),
  action: optional(oneOf(REPORT_ACTIONS)),
});
const rejectBody = object({ epoch: int(1, 1_000_000), uploader: uuid });
export const banBody = object({
  userId: uuid,
  reason: reasonRule,
  purgeHours: optional(int(0, 24)),
});

function bulkIds(v: unknown, path: string): number[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > MOD_LIMITS.bulkDeleteMax)
    throw new HttpError(400, `Invalid ${path}: send 1 to ${MOD_LIMITS.bulkDeleteMax} message ids.`);
  for (const n of v)
    if (!Number.isInteger(n) || n < 1 || n > Number.MAX_SAFE_INTEGER)
      throw new HttpError(400, `Invalid ${path}: ids are whole numbers.`);
  return v as number[];
}

/** Optional `{reason}` JSON body on DELETE (kick, moderator delete). No body means no reason. */
export async function optionalReason(request: Request): Promise<string | undefined> {
  if (!request.headers.get("Content-Type")?.includes("application/json")) return undefined;
  if (request.headers.get("Content-Length") === "0") return undefined;
  // Capped while it streams in (a chunked body has no Content-Length), never buffered whole before the check.
  const text = await readTextCapped(request, 3_000);
  if (!text.trim()) return undefined;
  if (text.length > 1_000) throw new HttpError(413, "Request is too large.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
  return cleanReason(object({ reason: reasonRule }).parse(parsed, "").reason);
}

export async function routeMod(request: Request, env: Env, url: URL, me: SessionUser): Promise<Response | null> {
  const match = url.pathname.match(GUILD_RE);
  if (!match) return null;
  const guildId = match[1];
  const rest = match[2] ?? "";
  const m = request.method;

  const isAudit = rest === "/audit" && m === "GET";
  const timeout = rest.match(TIMEOUT_RE);
  const bulk = rest.match(BULK_RE);
  const reportMsg = rest.match(REPORT_MSG_RE);
  const reject = rest.match(REJECT_RE);
  const isReports = rest === "/reports" && m === "GET";
  const isAutomod = rest === "/automod" && m === "PUT";
  const isSettings = rest === "/settings" && m === "PATCH";
  const handle = rest.match(REPORT_RE);
  const mine =
    isAudit ||
    isReports ||
    isAutomod ||
    isSettings ||
    (timeout && (m === "POST" || m === "DELETE")) ||
    (bulk && m === "POST") ||
    (reportMsg && m === "POST") ||
    (reject && m === "POST") ||
    (handle && m === "POST");
  if (!mine) return null;

  await requireMember(env, guildId, me.id);
  const stub = guildStub(env, guildId);
  const q = url.searchParams;
  const digits = (k: string): number | null => {
    const v = q.get(k);
    return v && /^\d{1,15}$/.test(v) ? Number(v) : null;
  };

  if (isAudit) {
    const actor = q.get("actor");
    const limit = digits("limit");
    return json(
      await call(() =>
        stub.auditPage(me.id, {
          before: digits("before"),
          limit: limit ?? 50,
          actor: actor && /^[0-9a-f-]{36}$/.test(actor) ? actor : null,
          action: q.get("action"),
        }),
      ),
    );
  }

  if (isAutomod) {
    const cfg = await readBody(request, automodRule, 4_000);
    return json({ automod: await call(() => stub.setAutomod(me.id, cfg)) });
  }

  if (isSettings) {
    const b = await readBody(request, settingsBody, 500);
    return json({ settings: await call(() => stub.setServerSettings(me.id, b)) });
  }

  if (timeout) {
    const target = timeout[1];
    if (m === "POST") {
      const b = await readBody(request, timeoutBody, 2_000);
      return json(await call(() => stub.timeoutMember(me.id, target, b.minutes, b.reason)));
    }
    return json(await call(() => stub.liftTimeout(me.id, target)));
  }

  if (bulk) {
    const b = await readBody(request, bulkBody, 2_000);
    return json(await call(() => stub.bulkDelete(me.id, bulk[1], b.ids, b.reason)));
  }

  if (reportMsg) {
    const b = await readBody(request, reportBody, 1_000);
    return json(await call(() => stub.report(me.id, reportMsg[1], Number(reportMsg[2]), b)), 201);
  }

  if (reject) {
    const b = await readBody(request, rejectBody, 500);
    await call(() => stub.rejectSeal(me.id, reject[1], b.epoch, b.uploader));
    return json({ ok: true });
  }

  if (isReports) {
    const s = q.get("status") ?? "open";
    if (s !== "all" && !(REPORT_STATUSES as readonly string[]).includes(s))
      throw new HttpError(400, "Unknown report status.");
    const limit = digits("limit");
    return json(await call(() => stub.reports(me.id, s as "all", digits("before"), limit ?? 50)));
  }

  if (handle) {
    const b = await readBody(request, handleBody, 500);
    return json(await call(() => stub.handleReport(me.id, Number(handle[1]), b.status, b.action)));
  }
  return null;
}

/**
 * Kick: the Guild checks permission and rank first (nothing changes yet), then D1 membership and the kicked member's
 * live invites go (D1 is authoritative, as for a ban), then the Guild removes them and writes the audit row.
 */
export async function kickRoute(
  env: Env,
  guildId: string,
  me: SessionUser,
  target: string,
  reason: string | undefined,
): Promise<Response> {
  const stub = guildStub(env, guildId);
  await call(() => stub.checkKick(me.id, target));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM guild_members WHERE guild_id = ?1 AND user_id = ?2").bind(guildId, target),
    env.DB.prepare("DELETE FROM guild_invites WHERE guild_id = ?1 AND created_by = ?2").bind(guildId, target),
  ]);
  forgetMember(guildId, target);
  return json(await call(() => stub.kickMember(me.id, target, reason)));
}

/** Ban (also in advance, for someone who is not a member): D1 first (authoritative), then the Guild removes and purges. */
export async function banRoute(
  env: Env,
  guildId: string,
  me: SessionUser,
  b: { userId: string; reason?: string; purgeHours?: number },
): Promise<Response> {
  const stub = guildStub(env, guildId);
  const hours = b.purgeHours ?? 0;
  if (!MOD_LIMITS.purgeHours.includes(hours)) throw new HttpError(400, "Purge 0, 1 or 24 hours.");
  await call(() => stub.checkBan(me.id, b.userId));
  const exists = await env.DB.prepare("SELECT 1 AS x FROM users WHERE id = ?1").bind(b.userId).first();
  if (!exists) throw new HttpError(404, "Not found.");
  const reason = cleanReason(b.reason);
  const [ins] = await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO guild_bans (guild_id, user_id, banned_by, created_at, reason) VALUES (?1, ?2, ?3, ?4, ?5)",
    ).bind(guildId, b.userId, me.id, Date.now(), reason ?? null),
    env.DB.prepare("DELETE FROM guild_members WHERE guild_id = ?1 AND user_id = ?2").bind(guildId, b.userId),
    env.DB.prepare("DELETE FROM guild_invites WHERE guild_id = ?1 AND created_by = ?2").bind(guildId, b.userId),
  ]);
  // A repeat ban of someone already banned (and not a member) is a no-op for the log; see banMember.
  const repeat = ins.meta.changes === 0;
  const res = await call(() => stub.banMember(me.id, b.userId, reason, hours, repeat));
  forgetMember(guildId, b.userId);
  return json(res);
}
