import { SELF } from "cloudflare:test";
import { decryptMessage, encryptMessage, newEpochKey, sealEpochKey, signSeal } from "../../shared/crypto/channelKeys";
import { toB64url } from "../../shared/crypto/bytes";
import { api, authKeyFor, freshIp, PASSWORD, SALT, type Client } from "./helpers";

/** A registered person with real identity keys, so seals can be created and signed like a browser would. */
export interface Member extends Client {
  userId: string;
  username: string;
  xPub: Uint8Array;
  xPriv: CryptoKey;
  edPriv: CryptoKey;
}

const raw = async (k: CryptoKey) => new Uint8Array((await crypto.subtle.exportKey("raw", k)) as ArrayBuffer);

export async function registerMember(username: string): Promise<Member> {
  const x = (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
  const e = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const client: Client = { cookie: "", ip: freshIp() };
  const res = await api(client, "POST", "/api/auth/register", {
    username,
    displayName: username,
    authKey: await authKeyFor(PASSWORD),
    salt: SALT,
    keys: {
      x25519: toB64url(await raw(x.publicKey)),
      ed25519: toB64url(await raw(e.publicKey)),
      wrapped: toB64url(new Uint8Array(60).fill(3)),
      recoveryWrapped: toB64url(new Uint8Array(60).fill(4)),
    },
  });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    ...client,
    userId: res.body.user.id,
    username,
    xPub: await raw(x.publicKey),
    xPriv: x.privateKey,
    edPriv: e.privateKey,
  };
}

/** A seal of `key` for `to`, signed by `by`, ready for the API. */
export async function sealFor(
  by: Member,
  guildId: string,
  channelId: string,
  epoch: number,
  key: Uint8Array,
  to: Member,
) {
  const sealed = await sealEpochKey(key, { guildId, channelId, epoch, recipientId: to.userId, recipientPub: to.xPub });
  const sig = await signSeal(by.edPriv, { guildId, channelId, epoch, recipientId: to.userId, sealed });
  return { recipient: to.userId, sealed, sig };
}

export interface TestGuild {
  guildId: string;
  channelId: string;
  /** Epoch keys known to the test, by channel and epoch. */
  keys: Map<string, Uint8Array>;
}

export const keyOf = (g: TestGuild, channelId: string, epoch: number) => g.keys.get(`${channelId}:${epoch}`)!;

export async function makeGuild(owner: Member, name = "Study group"): Promise<TestGuild> {
  const guildId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const key = newEpochKey();
  const res = await api(owner, "POST", "/api/guilds", {
    id: guildId,
    name,
    channel: {
      id: channelId,
      name: "general",
      type: "text",
      seals: [await sealFor(owner, guildId, channelId, 1, key, owner)],
    },
  });
  if (res.status !== 201) throw new Error(`makeGuild failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { guildId, channelId, keys: new Map([[`${channelId}:1`, key]]) };
}

/** Owner invites, `member` joins, and the owner's client seals the current key for them (as the app does). */
export async function addToGuild(owner: Member, member: Member, g: TestGuild, channelIds: string[] = [g.channelId]) {
  const inv = await api(owner, "POST", `/api/guilds/${g.guildId}/invites`, {});
  const code = inv.body.invite.code as string;
  const joined = await api(member, "POST", `/api/guilds/invite/${code}/join`, { accept: true });
  if (joined.status !== 200) throw new Error(`join failed: ${joined.status} ${JSON.stringify(joined.body)}`);
  for (const channelId of channelIds) {
    const epoch = (await api(owner, "GET", `/api/guilds/${g.guildId}/channels/${channelId}/keys`)).body.epoch as number;
    const res = await api(owner, "POST", `/api/guilds/${g.guildId}/channels/${channelId}/keys`, {
      epoch,
      seals: [await sealFor(owner, g.guildId, channelId, epoch, keyOf(g, channelId, epoch), member)],
    });
    if (res.status !== 200) throw new Error(`share key failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
}

export async function say(member: Member, g: TestGuild, text: string, channelId = g.channelId) {
  const epoch = (await api(member, "GET", `/api/guilds/${g.guildId}/channels/${channelId}/keys`)).body.epoch as number;
  const clientId = crypto.randomUUID();
  const body = await encryptMessage(keyOf(g, channelId, epoch), text, {
    guildId: g.guildId,
    channelId,
    epoch,
    authorId: member.userId,
    kind: "text",
    clientId,
  });
  return api(member, "POST", `/api/guilds/${g.guildId}/channels/${channelId}/messages`, { body, epoch, clientId });
}

export async function read(
  member: Member,
  g: TestGuild,
  message: { body: string; epoch: number; clientId: string; authorId: string },
  channelId = g.channelId,
) {
  return decryptMessage(keyOf(g, channelId, message.epoch), message.body, {
    guildId: g.guildId,
    channelId,
    epoch: message.epoch,
    authorId: message.authorId,
    kind: "text",
    clientId: message.clientId,
  });
}

export const openSocket = async (member: Member, guildId: string) =>
  SELF.fetch(`https://relay.test/api/guilds/${guildId}/ws`, {
    headers: {
      Upgrade: "websocket",
      Origin: "https://relay.test",
      Cookie: member.cookie,
      "CF-Connecting-IP": member.ip,
    },
  });
