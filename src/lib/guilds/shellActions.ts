import type { ChannelInfo, Structure } from "../../../shared/types/guilds";
import { can, P } from "../../../shared/permissions";

/** One to two letters for a server icon ("Game Night" -> "GN"). */
export function guildInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const letters = words.length === 1 ? [...words[0]].slice(0, 2) : words.slice(0, 2).map((w) => [...w][0]);
  return letters.join("").toUpperCase();
}

export interface ChannelSection {
  /** null for channels that sit outside every category. */
  id: string | null;
  name: string | null;
  channels: ChannelInfo[];
  unread: number;
}

/** Channels grouped by category, both sorted by position. Uncategorised channels come first. Empty categories stay (you can add to them). */
export function channelSections(s: Pick<Structure, "channels" | "categories">): ChannelSection[] {
  const byPos = (a: { position: number }, b: { position: number }) => a.position - b.position;
  const make = (id: string | null, name: string | null): ChannelSection => {
    const channels = s.channels.filter((c) => c.categoryId === id).sort(byPos);
    return { id, name, channels, unread: channels.reduce((n, c) => n + c.unread, 0) };
  };
  const known = new Set(s.categories.map((c) => c.id));
  const loose = s.channels.filter((c) => c.categoryId === null || !known.has(c.categoryId)).sort(byPos);
  const out: ChannelSection[] = [];
  if (loose.length)
    out.push({ id: null, name: null, channels: loose, unread: loose.reduce((n, c) => n + c.unread, 0) });
  for (const c of [...s.categories].sort(byPos)) out.push(make(c.id, c.name));
  return out;
}

/** Case-insensitive match: prefix first, then substring, then letters in order. Empty query returns unread channels first. */
export function matchChannels(channels: ChannelInfo[], query: string, limit = 30): ChannelInfo[] {
  const q = query.trim().toLowerCase().replace(/^#/, "");
  const score = (name: string) => {
    if (!q) return 1;
    const n = name.toLowerCase();
    if (n.startsWith(q)) return 3;
    if (n.includes(q)) return 2;
    let i = 0;
    for (const ch of n) if (ch === q[i]) i++;
    return i === q.length ? 1 : 0;
  };
  return channels
    .filter((c) => c.type !== "voice")
    .map((c) => ({ c, s: score(c.name) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || (q ? 0 : Number(b.c.unread > 0) - Number(a.c.unread > 0)))
    .slice(0, limit)
    .map((x) => x.c);
}

/** Only hides buttons; the Guild Durable Object decides. */
export function canManageChannels(me: Structure["me"] | undefined): boolean {
  return !!me && (me.isOwner || can(me.perms, P.manageChannels) || can(me.perms, P.admin));
}
export const canManageServer = (me: Structure["me"] | undefined): boolean =>
  !!me && (me.isOwner || can(me.perms, P.manageServer) || can(me.perms, P.admin));
export const canInvite = (me: Structure["me"] | undefined): boolean =>
  !!me && (me.isOwner || can(me.perms, P.invite) || can(me.perms, P.admin));
