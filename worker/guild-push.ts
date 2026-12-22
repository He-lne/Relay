import {
  parsePushPrefs,
  pushTopic,
  PUSH_BIG_SERVER,
  PUSH_COALESCE_MS,
  PUSH_FANOUT_CAP,
  wantsPush,
  type PushPayload,
  type PushPrefs,
} from "../shared/push";
import { can, P } from "../shared/permissions";
import type { Env } from "./env";
import { channelPerms } from "./guild-structure";
import { loadDevices, pushConfigured, sendPush, type PushDevice, type PushStats } from "./push";
import { marks, sql } from "./sql";
import { notePush } from "./usage";

/**
 * Push for server messages (Phase 9, B5 and B6). Runs inside the Guild Durable Object: who may be told is decided here
 * from the server's own data (members, permissions, live sockets, mirrored prefs), and the payload is ids only.
 */

export function ensurePushSchema(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS push_prefs (user_id TEXT PRIMARY KEY, prefs TEXT NOT NULL) WITHOUT ROWID");
}

export function getPrefs(sql: SqlStorage, userId: string): PushPrefs | null {
  const row = sql.exec("SELECT prefs FROM push_prefs WHERE user_id = ?1", userId).toArray()[0];
  if (!row) return null;
  return parsePushPrefs(JSON.parse(row.prefs as string));
}

/** Validates with the shared schema; returns null when invalid (the caller answers 400). */
export function savePrefs(sql: SqlStorage, userId: string, raw: unknown): PushPrefs | null {
  const prefs = parsePushPrefs(raw);
  if (!prefs) return null;
  sql.exec("INSERT OR REPLACE INTO push_prefs (user_id, prefs) VALUES (?1, ?2)", userId, JSON.stringify(prefs));
  return prefs;
}

export const dropPrefs = (sql: SqlStorage, userId: string): void => {
  sql.exec("DELETE FROM push_prefs WHERE user_id = ?1", userId);
};

export type Sender = (
  env: Env,
  targets: PushDevice[],
  payload: PushPayload,
  opts: { topic?: string; urgency?: "normal" | "high" },
) => Promise<PushStats>;
let sender: Sender = sendPush;
/** Tests inject a fake sender; call with no argument to restore. */
export const setPushSender = (s?: Sender): void => {
  sender = s ?? sendPush;
};

const DEVICE_CACHE_MS = 2 * 60 * 1000;
/** At most this many people are looked up per message (two D1 reads at most; devices are capped at 25 anyway). */
const MAX_RECIPIENTS = 200;

export interface Mentioned {
  users: string[];
  roles: string[];
  everyone: boolean;
}

export class GuildPush {
  private devices = new Map<string, { at: number; list: PushDevice[] }>();
  private turn = 0;
  private last = new Map<string, { at: number; mention: boolean }>();

  constructor(
    private readonly sql: SqlStorage,
    private readonly env: Env,
    private readonly host: {
      guildId: () => string | undefined;
      /** Users with a live socket to this Guild (zero subrequests). */
      online: () => Set<string>;
      /** Today's site-wide send count reached the soft cap: mentions only. */
      capped: () => Promise<boolean>;
    },
  ) {}

  /** Called after a member message was stored. Never throws. */
  async dispatch(authorId: string, channelId: string, mentions: Mentioned): Promise<PushStats | null> {
    try {
      return await this.run(authorId, channelId, mentions);
    } catch (e) {
      console.error("guild push failed", e instanceof Error ? e.name : "error");
      return null;
    }
  }

  private async run(authorId: string, channelId: string, mentions: Mentioned): Promise<PushStats | null> {
    const guildId = this.host.guildId();
    if (!guildId || !pushConfigured(this.env)) return null;
    const now = Date.now();
    const members = this.sql
      .exec("SELECT user_id FROM members")
      .toArray()
      .map((r) => r.user_id as string);
    const big = (this.sql.exec("SELECT COUNT(*) AS n FROM members").one().n as number) > PUSH_BIG_SERVER;

    const named = new Set(mentions.users);
    const viaRole = new Set<string>();
    if (mentions.roles.length) {
      for (const r of this.sql.exec(
        sql`SELECT user_id FROM member_roles WHERE role_id IN (${marks(mentions.roles.length)})`,
        ...mentions.roles,
      ))
        viaRole.add(r.user_id as string);
    }
    const prefs = new Map<string, PushPrefs>();
    for (const r of this.sql.exec("SELECT user_id, prefs FROM push_prefs").toArray()) {
      const p = parsePushPrefs(JSON.parse(r.prefs as string));
      if (p) prefs.set(r.user_id as string, p);
    }
    // @everyone and role pings only count for people who have not suppressed them (their own mirrored prefs).
    const isMentioned = (u: string) => {
      if (named.has(u)) return true;
      const p = prefs.get(u);
      return (mentions.everyone && !p?.suppressEveryone) || (viaRole.has(u) && !p?.suppressRoles);
    };
    const online = this.host.online();
    const capped = await this.host.capped();

    const mentionedList: string[] = [];
    const others: string[] = [];
    for (const u of members) {
      if (u === authorId || online.has(u)) continue;
      const mentioned = isMentioned(u);
      if (capped && !mentioned) continue;
      if (!wantsPush(prefs.get(u) ?? null, channelId, mentioned, now, big)) continue;
      const seen = this.last.get(`${u}:${channelId}`);
      // One push per person and channel per 30 s; a mention still breaks through a plain push.
      if (seen && now - seen.at < PUSH_COALESCE_MS && !(mentioned && !seen.mention)) continue;
      (mentioned ? mentionedList : others).push(u);
    }
    if (mentionedList.length + others.length === 0) return null;
    // Rotate where the plain recipients start, so the same first people do not always take the slots.
    if (others.length > 1) {
      const at = this.turn++ % others.length;
      others.push(...others.splice(0, at));
    }
    // Devices first (one cached read per 100 people), so people with no device never use a slot, then the costly
    // permission check only for people who can actually be reached, until the fan-out cap is full.
    const looked = [...mentionedList, ...others].slice(0, MAX_RECIPIENTS);
    const byUser = await this.devicesOf(looked, now);
    const mSet = new Set(mentionedList);
    const mDevices: PushDevice[] = [];
    const oDevices: PushDevice[] = [];
    const reached = new Set<string>();
    for (const u of looked) {
      if (mDevices.length + oDevices.length >= PUSH_FANOUT_CAP) break;
      const devs = byUser.get(u) ?? [];
      if (!devs.length) continue;
      if (!can(channelPerms(this.sql, u, channelId), P.view)) continue;
      reached.add(u);
      for (const d of devs) {
        if (mDevices.length + oDevices.length >= PUSH_FANOUT_CAP) break;
        (mSet.has(u) ? mDevices : oDevices).push(d);
      }
    }
    if (mDevices.length + oDevices.length === 0) return null;
    // Own topic for mentions: a plain push must not replace a queued mention at the push service.
    const topic = await pushTopic(channelId);
    const mentionTopic = await pushTopic(channelId + ":mention");
    const total: PushStats = { sent: 0, dropped: 0, dead: 0, failed: 0 };
    const add = (s: PushStats) => {
      total.sent += s.sent;
      total.dropped += s.dropped;
      total.dead += s.dead;
      total.failed += s.failed;
    };
    if (mDevices.length)
      add(
        await sender(
          this.env,
          mDevices,
          { v: 1, k: "mention", g: guildId, c: channelId, n: 1 },
          { topic: mentionTopic, urgency: "high" },
        ),
      );
    if (oDevices.length)
      add(
        await sender(
          this.env,
          oDevices,
          { v: 1, k: "m", g: guildId, c: channelId, n: 1 },
          { topic, urgency: "normal" },
        ),
      );

    for (const u of mentionedList) if (reached.has(u)) this.last.set(`${u}:${channelId}`, { at: now, mention: true });
    for (const u of others) if (reached.has(u)) this.last.set(`${u}:${channelId}`, { at: now, mention: false });
    if (this.last.size > 2000) for (const [k, v] of this.last) if (now - v.at > PUSH_COALESCE_MS) this.last.delete(k);
    await notePush(this.env, total);
    return total;
  }

  /** Devices per person; one D1 read for everyone not cached in the last 2 minutes (R4). */
  private async devicesOf(users: string[], now: number): Promise<Map<string, PushDevice[]>> {
    const out = new Map<string, PushDevice[]>();
    const missing: string[] = [];
    for (const u of users) {
      const hit = this.devices.get(u);
      if (hit && now - hit.at < DEVICE_CACHE_MS) out.set(u, hit.list);
      else missing.push(u);
    }
    // D1 allows 100 bound parameters per statement.
    for (let i = 0; i < missing.length; i += 100) {
      const part = missing.slice(i, i + 100);
      const rows = await loadDevices(this.env, part);
      for (const u of part) {
        const list = rows.filter((d) => d.userId === u);
        this.devices.set(u, { at: now, list });
        out.set(u, list);
      }
    }
    if (this.devices.size > 500) this.devices.clear();
    return out;
  }
}
