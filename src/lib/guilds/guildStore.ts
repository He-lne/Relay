import { useSyncExternalStore } from "react";
import type {
  ChannelInfo,
  GuildMessage,
  GuildSummary,
  MemberEntry,
  MemberUser,
  Structure,
} from "../../../shared/types/guilds";
import { loadIdentity } from "../identity";
import { guildApi, keyringApi } from "./guildApi";
import { Keyring } from "./keyring";
import { KeyChangedError } from "./pins";
import { connectGuild, type GuildEvent } from "./socket";

/** A message with its text opened (null while this device has no key for that epoch). */
export interface ShownMessage extends GuildMessage {
  text: string | null;
}

export interface GuildState {
  guilds: GuildSummary[];
  activeGuild: string | null;
  activeChannel: string | null;
  structure: Structure | null;
  members: MemberEntry[];
  users: Record<string, MemberUser>;
  messages: Record<string, ShownMessage[]>;
  /** channelId -> true while this device has no key for the channel's current epoch. */
  waitingForKeys: Record<string, boolean>;
  typing: Record<string, Record<string, number>>;
  online: boolean;
  error: string | null;
  /** Users whose identity key changed since we pinned it. Nothing is sealed to them until accepted. */
  keyChanged: string[];
}

const initial: GuildState = {
  guilds: [],
  activeGuild: null,
  activeChannel: null,
  structure: null,
  members: [],
  users: {},
  messages: {},
  waitingForKeys: {},
  typing: {},
  online: false,
  error: null,
  keyChanged: [],
};

let state: GuildState = initial;
const listeners = new Set<() => void>();
const set = (patch: Partial<GuildState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export const getGuildState = () => state;
export const useGuilds = <T>(select: (s: GuildState) => T): T =>
  useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => select(state),
  );

let me: { id: string } | null = null;
let ring: Keyring | null = null;
let socket: ReturnType<typeof connectGuild> | null = null;
let generation = 0; // bumps on every guild switch so late responses are dropped

const fail = (e: unknown) => set({ error: e instanceof Error ? e.message : "Something went wrong." });

export async function initGuilds(userId: string): Promise<void> {
  me = { id: userId };
  try {
    set({ guilds: await guildApi.list() });
  } catch (e) {
    fail(e);
  }
}

export function resetGuilds(): void {
  generation++;
  socket?.close();
  socket = null;
  ring = null;
  me = null;
  set({ ...initial });
}

async function open(m: ShownMessage[] | GuildMessage[], channelId: string): Promise<ShownMessage[]> {
  const r = ring;
  return Promise.all(m.map(async (x) => ({ ...x, text: r ? await r.decrypt(channelId, x) : null })));
}

export async function openGuild(guildId: string): Promise<void> {
  const gen = ++generation;
  socket?.close();
  set({
    activeGuild: guildId,
    activeChannel: null,
    structure: null,
    members: [],
    messages: {},
    waitingForKeys: {},
    error: null,
  });
  const found = await loadIdentity();
  if (!found || !me) return fail(new Error("Unlock your account to open servers."));
  ring = new Keyring(guildId, { userId: me.id, identity: found.identity }, keyringApi);
  try {
    const [structure, roster] = await Promise.all([guildApi.structure(guildId), guildApi.members(guildId)]);
    if (gen !== generation) return;
    set({ structure, members: roster.members, users: Object.fromEntries(roster.users.map((u) => [u.id, u])) });
    const first = structure.channels.find((c) => c.type !== "voice");
    if (first) await openChannel(first.id);
  } catch (e) {
    if (gen === generation) fail(e);
  }
  if (gen !== generation) return;
  socket = connectGuild(guildId, {
    onEvent: (e) => void onEvent(guildId, e),
    onState: (online) => set({ online }),
    onOpen: () => void resync(guildId),
  });
}

async function resync(guildId: string): Promise<void> {
  if (state.activeGuild !== guildId) return;
  try {
    set({ structure: await guildApi.structure(guildId) });
    if (state.activeChannel) await loadMessages(state.activeChannel);
  } catch (e) {
    fail(e);
  }
}

export async function openChannel(channelId: string): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId || !ring) return;
  const gen = generation;
  set({ activeChannel: channelId });
  try {
    await ring.load(channelId);
  } catch (e) {
    if (e instanceof KeyChangedError) set({ keyChanged: [...state.keyChanged, e.userId] });
  }
  if (gen !== generation) return;
  set({ waitingForKeys: { ...state.waitingForKeys, [channelId]: !ring.hasCurrentKey(channelId) } });
  await loadMessages(channelId);
  void shareKeys(channelId);
}

async function loadMessages(channelId: string): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  const gen = generation;
  const raw = await guildApi.messages(guildId, channelId);
  const shown = await open(
    [...raw].sort((a, b) => a.id - b.id),
    channelId,
  );
  if (gen !== generation) return;
  set({ messages: { ...state.messages, [channelId]: shown } });
  const last = shown[shown.length - 1];
  if (last && state.activeChannel === channelId) void markRead(channelId, last.id);
}

export async function loadOlder(channelId: string): Promise<boolean> {
  const guildId = state.activeGuild;
  const have = state.messages[channelId] ?? [];
  if (!guildId || !have.length) return false;
  const raw = await guildApi.messages(guildId, channelId, have[0].id);
  if (!raw.length) return false;
  const older = await open(
    [...raw].sort((a, b) => a.id - b.id),
    channelId,
  );
  set({ messages: { ...state.messages, [channelId]: [...older, ...have] } });
  return true;
}

async function markRead(channelId: string, id: number): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId || !state.structure) return;
  set({
    structure: {
      ...state.structure,
      channels: state.structure.channels.map((c) => (c.id === channelId ? { ...c, lastReadId: id, unread: 0 } : c)),
    },
  });
  await guildApi.markRead(guildId, channelId, id).catch(() => {});
}

/** Seals the current key for anyone who can see the channel but has none. Only holders of the key can do this. */
async function shareKeys(channelId: string): Promise<void> {
  try {
    await ring?.shareWithKeyless(channelId);
  } catch (e) {
    if (e instanceof KeyChangedError) set({ keyChanged: [...state.keyChanged, e.userId] });
  }
}

async function onEvent(guildId: string, e: GuildEvent): Promise<void> {
  if (state.activeGuild !== guildId) return;
  switch (e.type) {
    case "structure":
      return void guildApi.structure(guildId).then((structure) => set({ structure }), fail);
    case "member-join":
    case "member-leave": {
      const roster = await guildApi.members(guildId).catch(() => null);
      if (!roster) return;
      ring?.refreshMembers().catch(() => {});
      set({ members: roster.members, users: Object.fromEntries(roster.users.map((u) => [u.id, u])) });
      if (e.type === "member-join" && state.activeChannel) void shareKeys(state.activeChannel);
      return;
    }
    case "rotated":
      if (e.channelId === state.activeChannel) await openChannel(e.channelId);
      return;
    case "message": {
      const [shown] = await open([e.message], e.message.channelId);
      const list = state.messages[e.message.channelId] ?? [];
      if (list.some((x) => x.id === shown.id || x.clientId === shown.clientId)) return;
      set({ messages: { ...state.messages, [e.message.channelId]: [...list, shown] } });
      if (e.message.channelId === state.activeChannel) void markRead(e.message.channelId, shown.id);
      else bumpUnread(e.message.channelId);
      return;
    }
    case "edit": {
      const [shown] = await open([e.message], e.message.channelId);
      const list = state.messages[e.message.channelId] ?? [];
      set({ messages: { ...state.messages, [e.message.channelId]: list.map((x) => (x.id === shown.id ? shown : x)) } });
      return;
    }
    case "delete":
      set({
        messages: {
          ...state.messages,
          [e.channelId]: (state.messages[e.channelId] ?? []).filter((x) => x.id !== e.id),
        },
      });
      return;
    case "reactions": {
      const list = state.messages[e.channelId] ?? [];
      set({
        messages: {
          ...state.messages,
          [e.channelId]: list.map((x) =>
            x.id === e.id ? { ...x, reactions: e.reactions as GuildMessage["reactions"] } : x,
          ),
        },
      });
      return;
    }
    case "typing": {
      if (e.userId === me?.id) return;
      const now = Date.now();
      set({ typing: { ...state.typing, [e.channelId]: { ...state.typing[e.channelId], [e.userId]: now } } });
      return;
    }
  }
}

function bumpUnread(channelId: string): void {
  if (!state.structure) return;
  set({
    structure: {
      ...state.structure,
      channels: state.structure.channels.map((c: ChannelInfo) =>
        c.id === channelId ? { ...c, unread: c.unread + 1 } : c,
      ),
    },
  });
}

// ---- actions ----

export async function sendMessage(channelId: string, text: string, replyTo: number | null = null): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId || !ring) return;
  const { body, epoch, clientId } = await ring.encrypt(channelId, text);
  const sent = await guildApi.send(guildId, channelId, { body, epoch, clientId, replyTo });
  const [shown] = await open([sent], channelId);
  const list = state.messages[channelId] ?? [];
  if (!list.some((x) => x.id === shown.id)) set({ messages: { ...state.messages, [channelId]: [...list, shown] } });
}

export const sendTyping = (channelId: string) => socket?.sendTyping(channelId);

export async function createGuild(name: string, firstChannelName = "general"): Promise<string> {
  const found = await loadIdentity();
  if (!found || !me) throw new Error("Unlock your account first.");
  const id = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const r = new Keyring(id, { userId: me.id, identity: found.identity }, keyringApi);
  const self: MemberUser = {
    id: me.id,
    username: "",
    displayName: "",
    x25519: found.identity.x25519Public,
    ed25519: found.identity.ed25519Public,
  };
  const { seals } = await r.newChannelKey(channelId, [self]);
  const guild = await guildApi.create({
    id,
    name,
    channel: { id: channelId, name: firstChannelName, type: "text", seals },
  });
  set({ guilds: [...state.guilds, guild] });
  return guild.id;
}

export async function createChannel(
  name: string,
  opts: { categoryId?: string | null; isPrivate?: boolean; topic?: string } = {},
): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId || !ring) return;
  const id = crypto.randomUUID();
  // Everyone who can see a new channel gets its first key at creation; a private channel starts with only the creator.
  const recipients = opts.isPrivate
    ? [state.users[me!.id]].filter(Boolean)
    : Object.values(state.users).filter((u) => u.x25519 && u.ed25519);
  const { seals } = await ring.newChannelKey(id, recipients);
  await guildApi.createChannel(guildId, { id, name, type: "text", seals, ...opts });
  set({ structure: await guildApi.structure(guildId) });
}

/** After a kick or ban, or when someone loses access, issue a new key so they cannot read what comes next. */
export async function rotateKeys(channelId: string): Promise<void> {
  await ring?.rotate(channelId);
  set({ waitingForKeys: { ...state.waitingForKeys, [channelId]: false } });
}

export async function kickMember(userId: string): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  await guildApi.kick(guildId, userId);
  await rotateAll();
}

export async function banMember(userId: string): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  await guildApi.ban(guildId, userId);
  await rotateAll();
}

async function rotateAll(): Promise<void> {
  for (const c of state.structure?.channels ?? []) {
    if (c.type === "voice") continue;
    try {
      await ring?.load(c.id);
      if (ring?.hasCurrentKey(c.id)) await ring.rotate(c.id);
    } catch (e) {
      fail(e);
    }
  }
}

export async function joinWithCode(code: string): Promise<string> {
  const { guildId } = await guildApi.join(code);
  set({ guilds: await guildApi.list() });
  return guildId;
}

export async function leaveGuild(guildId: string): Promise<void> {
  await guildApi.leave(guildId);
  if (state.activeGuild === guildId) {
    generation++;
    socket?.close();
    set({ activeGuild: null, activeChannel: null, structure: null, messages: {} });
  }
  set({ guilds: state.guilds.filter((g) => g.id !== guildId) });
}

export async function refreshStructure(): Promise<void> {
  const g = state.activeGuild;
  if (g) set({ structure: await guildApi.structure(g) });
}
