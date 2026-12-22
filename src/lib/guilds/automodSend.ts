import { hasClientRules } from "../../../shared/automod";
import { can, P } from "../../../shared/permissions";
import type { Structure } from "../../../shared/types/guilds";
import type { Rule } from "./automod";

/**
 * The sender side of client-evaluated automod. Advisory: it only stops this device from sending (a modified client
 * skips it). The evaluator is a separate chunk, fetched the first time a server that has rules is used.
 * Moderators (manageMessages) and exempt roles or channels are never blocked.
 */
const recent = new Map<string, string[]>();
const KEEP = 10;

const needsCheck = (s: Structure | null): s is Structure & { automod: NonNullable<Structure["automod"]> } =>
  !!s?.automod && hasClientRules(s.automod) && s.automod.client !== "hide" && !can(s.me.perms, P.manageMessages);

/** The rule a text breaks, or null. `repeat` also compares with this person's recent messages in the channel. */
export async function automodVerdict(
  s: Structure | null,
  guildId: string,
  channelId: string,
  text: string,
  edit = false,
): Promise<Rule | null> {
  if (!needsCheck(s)) return null;
  const { evaluate, isExempt } = await import("./automod");
  if (isExempt(s.automod, { roleIds: s.me.roleIds, channelId })) return null;
  const v = evaluate(s.automod, text, edit ? {} : { recent: recent.get(`${guildId}:${channelId}`) });
  return v.hit ? (v.rule ?? null) : null;
}

/** After a successful send: remember it so "the same message again" can be spotted. */
export async function automodSent(s: Structure | null, guildId: string, channelId: string, text: string) {
  if (!s?.automod?.repeat.on) return;
  const { repeatKey } = await import("./automod");
  const key = `${guildId}:${channelId}`;
  recent.set(key, [...(recent.get(key) ?? []), repeatKey(text)].slice(-KEEP));
}

export const forgetAutomod = () => recent.clear();
