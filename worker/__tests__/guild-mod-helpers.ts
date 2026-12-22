import { env, runInDurableObject } from "cloudflare:test";
import { expect } from "vitest";
import { api, db } from "./helpers";
import { type Member, type TestGuild } from "./guild-helpers";

import { addToGuild as join } from "./guild-helpers";
export { makeGuild, registerMember, say, openSocket } from "./guild-helpers";

/** Joins through an invite like the app does, then forgets the "invite.create" audit row so audit tests start clean. */
export async function addToGuild(owner: Member, member: Member, g: TestGuild, channelIds?: string[]) {
  await join(owner, member, g, channelIds);
  await inGuild(g, (i) => {
    i.sql.exec("DELETE FROM audit WHERE action = 'invite.create'");
    i.audit.count = null; // the log keeps a row count in memory
  });
}
export { sayWith } from "./guild-phase4-helpers";
export type { Member, TestGuild };

export async function reset() {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM usage_daily"),
    db.prepare("DELETE FROM guild_invites"),
    db.prepare("DELETE FROM guild_bans"),
    db.prepare("DELETE FROM guild_members"),
    db.prepare("DELETE FROM guilds"),
    db.prepare("DELETE FROM users"),
  ]);
}

export const base = (g: TestGuild) => `/api/guilds/${g.guildId}`;

/** Runs `fn` inside the guild's Durable Object (access to the real instance, sql included). */
export function inGuild<T>(g: TestGuild, fn: (instance: any) => T | Promise<T>): Promise<T> {
  const ns = (env as any).GUILD as { get(id: unknown): unknown; idFromName(n: string): unknown };
  return (runInDurableObject as any)(ns.get(ns.idFromName(g.guildId)), fn);
}

export async function roleFor(owner: Member, g: TestGuild, member: Member, name: string, perms: number) {
  const r = await api(owner, "POST", `${base(g)}/roles`, { name, perms });
  expect(r.status).toBe(201);
  const a = await api(owner, "PUT", `${base(g)}/members/${member.userId}/roles/${r.body.role.id}`, { add: true });
  expect(a.status).toBe(200);
  return r.body.role.id as string;
}

/** Key rotation is limited to once a minute; tests that rotate right after creating a channel move the clock back. */
export const backdate = (g: TestGuild) => inGuild(g, (i) => i.sql.exec("UPDATE channels SET rotated_at = 0"));

/** A second channel (owner seals the epoch-1 key for every given member who can see it). */
export async function makeChannel(owner: Member, g: TestGuild, members: Member[], extra: Record<string, unknown> = {}) {
  const { newEpochKey } = await import("../../shared/crypto/channelKeys");
  const { sealFor } = await import("./guild-helpers");
  const id = crypto.randomUUID();
  const key = newEpochKey();
  g.keys.set(`${id}:1`, key);
  const seals = [];
  // A private channel starts with only its creator able to see it.
  for (const m of extra.isPrivate ? [owner] : [owner, ...members])
    seals.push(await sealFor(owner, g.guildId, id, 1, key, m));
  const res = await api(owner, "POST", `${base(g)}/channels`, { id, name: "side", type: "text", seals, ...extra });
  expect(res.status).toBe(201);
  return id;
}
