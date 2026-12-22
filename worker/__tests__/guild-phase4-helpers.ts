import { encryptMessage } from "../../shared/crypto/channelKeys";
import { api, db } from "./helpers";
import { addToGuild, keyOf, makeGuild, registerMember, type Member, type TestGuild } from "./guild-helpers";

export { addToGuild, makeGuild, registerMember };
export type { Member, TestGuild };

export async function resetDb() {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM usage_daily"),
    db.prepare("DELETE FROM guild_members"),
    db.prepare("DELETE FROM guilds"),
    db.prepare("DELETE FROM users"),
  ]);
}

export const base = (g: TestGuild) => `/api/guilds/${g.guildId}`;

/** Like `say`, with optional mention metadata. */
export async function sayWith(member: Member, g: TestGuild, text: string, extra: Record<string, unknown> = {}) {
  const channelId = g.channelId;
  const epoch = (await api(member, "GET", `${base(g)}/channels/${channelId}/keys`)).body.epoch as number;
  const clientId = crypto.randomUUID();
  const body = await encryptMessage(keyOf(g, channelId, epoch), text, {
    guildId: g.guildId,
    channelId,
    epoch,
    authorId: member.userId,
    kind: "text",
    clientId,
  });
  return api(member, "POST", `${base(g)}/channels/${channelId}/messages`, { body, epoch, clientId, ...extra });
}

export async function channelInfo(member: Member, g: TestGuild) {
  const s = await api(member, "GET", `${base(g)}/structure`);
  return s.body.structure.channels.find((c: { id: string }) => c.id === g.channelId);
}
