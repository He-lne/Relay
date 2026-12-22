import {
  AUTOMOD_LIMITS,
  AutomodError,
  loadAutomod,
  parseAutomod,
  type AutomodConfig,
  type ServerRule,
} from "../shared/automod";
import { can, P, type MemberContext, type PermissionName } from "../shared/permissions";
import type { AuditLog } from "./guild-audit";
import { fail, metaGet } from "./guild-structure";

/**
 * Server-enforced automod (Phase 8f): metadata only. The server cannot read messages, so the only rules it can
 * enforce are how often someone sends and how many people/roles one message names. Word, link, caps and repeat
 * rules are advisory and evaluated by clients (src/lib/guilds/automod.ts).
 *
 * Cost: counters live in memory (no rows, lost on hibernation which only loosens a limit); the config is one
 * `meta` row, written only when a manager edits it, cached for the life of the object.
 */
export interface AutomodHost {
  sql: SqlStorage;
  audit: AuditLog;
  member(userId: string): MemberContext;
  authorize(actor: string, need: PermissionName, target?: string): void;
  recheckVoice(): void;
  broadcastAll(event: object): void;
}

export class AutomodState {
  config: AutomodConfig | undefined;
  /** user -> send times inside the window (at most max + 1 kept). */
  rate = new Map<string, number[]>();
}

const META_KEY = "automod";

export function automodConfig(sql: SqlStorage, st: AutomodState): AutomodConfig {
  return (st.config ??= loadAutomod(metaGet(sql, META_KEY)));
}

/** The raw stored config for the structure payload (null when never set, so old servers send nothing extra). */
export function automodForStructure(sql: SqlStorage, st: AutomodState): AutomodConfig | null {
  return metaGet(sql, META_KEY) ? automodConfig(sql, st) : null;
}

/** Needs manageServer. Validated and size-capped; one row write and one audit row. */
export function setAutomod(h: AutomodHost, st: AutomodState, actor: string, raw: unknown): AutomodConfig {
  h.authorize(actor, "manageServer");
  let cfg: AutomodConfig;
  try {
    cfg = parseAutomod(raw);
  } catch (e) {
    if (e instanceof AutomodError) fail(400, e.message);
    throw e;
  }
  h.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES (?1, ?2)", META_KEY, JSON.stringify(cfg));
  st.config = cfg;
  st.rate.clear();
  h.audit.record(actor, "automod.update", null, {
    words: cfg.words.length,
    hosts: cfg.links.hosts.length,
    rate: cfg.rate.on ? cfg.rate.max : 0,
    mentions: cfg.mentions.on ? cfg.mentions.max : 0,
  });
  h.broadcastAll({ type: "structure" });
  return cfg;
}

/** Moderators and administrators are never limited; so are people and channels the config exempts. */
function exempt(h: AutomodHost, cfg: AutomodConfig, userId: string, channelId: string, perms: number): boolean {
  if (can(perms, P.manageMessages) || can(perms, P.manageServer)) return true;
  if (cfg.exemptChannels.includes(channelId)) return true;
  return cfg.exemptRoles.length > 0 && h.member(userId).roles.some((r) => cfg.exemptRoles.includes(r.id));
}

/** Automatic timeout. The actor in the audit row is the literal "automod". */
function autoTimeout(h: AutomodHost, userId: string, rule: "rate" | "mentions", r: ServerRule): never {
  const until = Date.now() + r.minutes * 60_000;
  h.sql.exec("UPDATE members SET timeout_until = ?2 WHERE user_id = ?1", userId, until);
  h.audit.record("automod", "automod.timeout", userId, { rule, minutes: r.minutes, until });
  h.recheckVoice();
  h.broadcastAll({ type: "member-timeout", userId, until });
  fail(403, `This server's automod timed you out for ${r.minutes} minutes.`);
}

/**
 * Called by `send` after the permission, slow-mode and mention checks. Throws 429 (rate) or 400 (mentions) with a
 * clear message, or times the sender out when the rule says so.
 */
export function automodGate(
  h: AutomodHost,
  st: AutomodState,
  userId: string,
  channelId: string,
  perms: number,
  mentionCount: number,
): void {
  const cfg = automodConfig(h.sql, st);
  if (!cfg.rate.on && !cfg.mentions.on) return;
  if (exempt(h, cfg, userId, channelId, perms)) return;
  const now = Date.now();
  if (cfg.mentions.on && mentionCount > cfg.mentions.max) {
    if (cfg.mentions.action === "timeout") autoTimeout(h, userId, "mentions", cfg.mentions);
    fail(400, `This server allows at most ${cfg.mentions.max} mentions in one message.`);
  }
  if (cfg.rate.on) {
    if (st.rate.size > 2000)
      for (const [u, ts] of st.rate)
        if (!ts.length || now - ts[ts.length - 1] > AUTOMOD_LIMITS.rateWindowMs) st.rate.delete(u);
    const recent = (st.rate.get(userId) ?? []).filter((t) => now - t < AUTOMOD_LIMITS.rateWindowMs);
    recent.push(now);
    if (recent.length > cfg.rate.max + 1) recent.shift();
    st.rate.set(userId, recent);
    if (recent.length > cfg.rate.max) {
      if (cfg.rate.action === "timeout") autoTimeout(h, userId, "rate", cfg.rate);
      fail(429, "You are sending messages too fast for this server. Wait a few seconds.");
    }
  }
}
