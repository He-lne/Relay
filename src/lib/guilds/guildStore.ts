import { useSyncExternalStore } from "react";
import { clearAttachmentCache } from "./pictureCache";
import type {
  ChannelInfo,
  GuildMessage,
  GuildSummary,
  MemberEntry,
  MemberUser,
  MessageMentions,
  Structure,
} from "../../../shared/types/guilds";
import { can, P } from "../../../shared/permissions";
import type { Report } from "../../../shared/types/moderation";
import { loadIdentity } from "../identity";
import { translateDynamic } from "../../i18n/core";
import { notifyGuildMessage } from "../notify/dispatch";
import { automodSent, automodVerdict, forgetAutomod } from "./automodSend";
import { offlineStore } from "../offline/store";
import { outboxFor, OutboxError, type QueuedMessage } from "../offline/outbox";
import { registerOutboxSync } from "../offline/sync";
import { shownName } from "./names";
import { guildApi, keyringApi } from "./guildApi";
import { Keyring } from "./keyring";
import { KeyChangedError } from "./pins";
import { unindexMessages } from "./searchIndex";
import { connectGuild, type GuildEvent, type VoiceFlags, type VoiceMediaMessage } from "./socket";

/** A message a moderator removed from this person's own history: kept as a notice until dismissed. */
export interface Removal {
  channelId: string;
  id: number;
  reason: string | null;
  at: number;
}

/** A bot's private reply to a slash command I ran: shown only to me, never stored. */
export interface BotReply {
  id: string;
  botName: string;
  command: string;
  channelId: string;
  content: string;
  at: number;
}
/** Why a slash command did not run (offline bot, rate limit, no permission...). Shown once, then cleared. */
export interface BotNotice {
  code: string;
  command?: string;
  at: number;
}

/** A message with its text opened (null while this device has no key for that epoch). */
export interface ShownMessage extends GuildMessage {
  text: string | null;
  /** Written without a connection and waiting in the outbox ("queued"), or refused by the server ("failed"). */
  pending?: "queued" | "failed";
}

interface GuildState {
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
  /** channelId -> pinned messages (loaded when the channel opens). */
  pins: Record<string, ShownMessage[]>;
  /** The signed-in user's id. */
  meId: string | null;
  online: boolean;
  error: string | null;
  /** Users whose identity key changed since we pinned it. Nothing is sealed to them until accepted. */
  keyChanged: string[];
  /** Open reports in this server (moderators only; 0 for everyone else). */
  reportsOpen: number;
  /** Notices that a moderator removed my message (newest last, at most MAX_REMOVALS). */
  removals: Removal[];
  /** Private replies from bots (newest last, at most MAX_BOT_REPLIES). */
  botReplies: BotReply[];
  botNotice: BotNotice | null;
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
  pins: {},
  meId: null,
  online: false,
  error: null,
  keyChanged: [],
  reportsOpen: 0,
  removals: [],
  botReplies: [],
  botNotice: null,
};

let state: GuildState = initial;
const listeners = new Set<() => void>();
const set = (patch: Partial<GuildState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export const useGuilds = <T>(select: (s: GuildState) => T): T =>
  useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => select(state),
  );

/** Extension points for the lazily loaded voice store (guildStore never imports voice code). */
export const guildHooks = {
  event: new Set<(guildId: string, e: GuildEvent) => void>(),
  /** Every socket (re)connect, including the first. */
  open: new Set<(guildId: string) => void>(),
  /** The active guild changed or closed (the socket for `guildId` is gone). */
  close: new Set<(guildId: string | null) => void>(),
};
const closing = (guildId: string | null) => guildHooks.close.forEach((h) => h(guildId));

let me: { id: string } | null = null;
let ring: Keyring | null = null;
let socket: ReturnType<typeof connectGuild> | null = null;
let generation = 0; // bumps on every guild switch so late responses are dropped

const MAX_LIVE_MESSAGES = 500;
const TYPING_TTL = 5000;
const SHARE_KEYS_EVERY = 60_000;
const MARK_READ_EVERY = 3000;
const MAX_REMOVALS = 20;
const MAX_BOT_REPLIES = 10;
const SEAL_RETRY_MS = 4000;

/** Runs `fn` once per burst of calls (after `wait` ms), never overlapping; a call during a run schedules one more. */
function coalesced(fn: () => Promise<void>, wait = 300) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  const run = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await fn();
    } catch {
      /* the next event or reconnect resyncs */
    } finally {
      running = false;
      if (again) {
        again = false;
        schedule();
      }
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), wait);
  };
  return {
    schedule,
    cancel() {
      clearTimeout(timer);
      again = false;
    },
  };
}

/** Users by id, each carrying this server's nickname from the member row. */
function usersOf(
  roster: { members: MemberEntry[]; users: MemberUser[] },
  previous: Record<string, MemberUser> = {},
): Record<string, MemberUser> {
  const nick = new Map(roster.members.map((m) => [m.userId, m.nickname ?? null]));
  const out: Record<string, MemberUser> = {};
  for (const u of roster.users) {
    const next = { ...u, nickname: nick.get(u.id) ?? null };
    const old = previous[u.id];
    // Keep the old object when nothing changed, so memoised rows for everyone else do not re-render on a roster refresh.
    out[u.id] = old && JSON.stringify(old) === JSON.stringify(next) ? old : next;
  }
  return out;
}

const structureSync = coalesced(async () => {
  const guildId = state.activeGuild;
  if (!guildId) return;
  const gen = generation;
  const structure = await guildApi.structure(guildId);
  if (gen === generation) set({ structure });
});

const rosterSync = coalesced(async () => {
  const guildId = state.activeGuild;
  if (!guildId) return;
  const gen = generation;
  const roster = await guildApi.members(guildId);
  if (gen !== generation) return;
  ring?.refreshMembers().catch(() => {});
  set({ members: roster.members, users: usersOf(roster, state.users) });
  if (state.activeChannel) void shareKeys(state.activeChannel, true);
});

/** Per-channel state for read receipts and key sharing, so a busy channel is not one request per event. */
const reads = new Map<string, { sent: number; latest: number; timer?: ReturnType<typeof setTimeout> }>();
const sharedAt = new Map<string, number>();
const sealRetry = new Set<string>();

function dropBackgroundWork(): void {
  structureSync.cancel();
  rosterSync.cancel();
  for (const r of reads.values()) clearTimeout(r.timer);
  reads.clear();
  sharedAt.clear();
}

const addKeyChanged = (userId: string) => {
  if (!state.keyChanged.includes(userId)) set({ keyChanged: [...state.keyChanged, userId] });
};

const fail = (e: unknown) => set({ error: e instanceof Error ? e.message : "Something went wrong." });

const onBackOnline = () => void flushOutbox().catch(() => {});

export async function initGuilds(userId: string): Promise<void> {
  me = { id: userId };
  window.addEventListener("online", onBackOnline);
  set({ meId: userId });
  try {
    const list = await guildApi.list();
    set({ guilds: list });
    // Saved messages of servers I have left (or was removed from while the app was closed) are erased.
    void offlineStore(userId)
      .retainGuilds(list.map((g) => g.id))
      .catch(() => {});
  } catch (e) {
    fail(e);
  }
}

/** Called when the servers area closes: drops the socket, keys and every cached message. */
/** Decrypted pictures belong to the signed-in account and the open server: free them (and their memory) when either goes. */
function freePictures(): void {
  clearAttachmentCache();
}

export function resetGuilds(): void {
  window.removeEventListener("online", onBackOnline);
  closing(state.activeGuild);
  generation++;
  dropBackgroundWork();
  socket?.close();
  socket = null;
  ring = null;
  me = null;
  freePictures();
  forgetAutomod();
  set({ ...initial });
}

/** Puts a sent message where its id belongs (decryptions finish in any order); "not sent yet" ones stay at the end. */
function insertById(list: ShownMessage[], shown: ShownMessage): ShownMessage[] {
  const at = list.findIndex((x) => !x.pending && x.id > shown.id);
  if (at === -1) return [...list, shown];
  return [...list.slice(0, at), shown, ...list.slice(at)];
}

async function open(m: GuildMessage[], channelId: string): Promise<ShownMessage[]> {
  const r = ring;
  return Promise.all(m.map(async (x) => ({ ...x, text: r ? await r.decrypt(channelId, x) : null })));
}

export async function openGuild(guildId: string): Promise<void> {
  if (state.activeGuild !== guildId) closing(state.activeGuild);
  const gen = ++generation;
  dropBackgroundWork();
  socket?.close();
  socket = null;
  ring = null;
  if (state.activeGuild !== guildId) freePictures();
  set({
    activeGuild: guildId,
    activeChannel: null,
    structure: null,
    members: [],
    messages: {},
    waitingForKeys: {},
    typing: {},
    pins: {},
    error: null,
    reportsOpen: 0,
    removals: [],
  });
  const found = await loadIdentity();
  if (gen !== generation) return;
  if (!found || !me) return fail(new Error("Unlock your account to open servers."));
  ring = new Keyring(guildId, { userId: me.id, identity: found.identity }, keyringApi);
  try {
    const [structure, roster] = await Promise.all([guildApi.structure(guildId), guildApi.members(guildId)]);
    if (gen !== generation) return;
    set({ structure, members: roster.members, users: usersOf(roster) });
    void loadReportCount(guildId, structure.me.perms, gen);
    const first = structure.channels.find((c) => c.type !== "voice");
    if (first) await openChannel(first.id);
  } catch (e) {
    if (gen === generation) fail(e);
  }
  if (gen !== generation) return;
  let first = true;
  socket = connectGuild(guildId, {
    onEvent: (e) => void onEvent(guildId, e).catch(() => {}),
    onState: (online) => set({ online }),
    // The first open follows a fresh load; only a reconnect can have missed events.
    onOpen: () => {
      guildHooks.open.forEach((h) => h(guildId));
      void flushOutbox().catch(() => {}); // anything written offline (or left from an earlier session) goes out now
      if (first) first = false;
      else void resync(guildId);
    },
  });
}

/** Moderators learn how many reports are open (one tiny request); the `reports-open` frame keeps it current. */
async function loadReportCount(guildId: string, perms: number | undefined, gen: number): Promise<void> {
  if (perms === undefined || !can(perms, P.manageMessages)) return;
  try {
    const r = await guildApi.reports(guildId, "open", null, 1);
    if (gen === generation) set({ reportsOpen: r.open });
  } catch {
    /* the badge appears with the next frame */
  }
}

/** After a reconnect: structure, roster, and the open channel's keys and messages may all have changed. */
async function resync(guildId: string): Promise<void> {
  if (state.activeGuild !== guildId) return;
  structureSync.schedule();
  rosterSync.schedule();
  if (state.activeChannel) await openChannel(state.activeChannel);
}

export async function openChannel(channelId: string): Promise<void> {
  const r = ring;
  if (!state.activeGuild || !r) return;
  const gen = generation;
  // Only the open channel's messages stay in memory; the rest are fetched again when opened.
  const kept = state.messages[channelId];
  set({ activeChannel: channelId, messages: kept ? { [channelId]: kept } : {} });
  try {
    await r.load(channelId);
  } catch (e) {
    if (e instanceof KeyChangedError) addKeyChanged(e.userId);
  }
  if (gen !== generation) return;
  set({ waitingForKeys: { ...state.waitingForKeys, [channelId]: !r.hasCurrentKey(channelId) } });
  try {
    await loadMessages(channelId);
  } catch (e) {
    if (gen === generation) fail(e);
    return;
  }
  if (gen === generation && state.activeChannel === channelId) void shareKeys(channelId);
}

async function loadMessages(channelId: string): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  const gen = generation;
  let raw: GuildMessage[];
  let offline = false;
  try {
    raw = await guildApi.messages(guildId, channelId);
    if (me) {
      const store = offlineStore(me.id);
      // Newest page from the server: save it, then forget saved rows the server no longer has (deleted while offline).
      void store
        .putMessages(channelId, raw, guildId)
        .then(() => store.reconcile(channelId, raw))
        .catch(() => {});
    }
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 404 && me)
      void offlineStore(me.id)
        .clearChannels([channelId])
        .catch(() => {});
    if (status !== 0 || !me) throw e;
    // No connection: the ciphertext rows saved on this device, decrypted in memory like any other message.
    raw = await offlineStore(me.id).getMessages(channelId);
    if (
      !raw.length &&
      !(
        await outboxFor(me.id)
          .list({ channelId })
          .catch(() => [])
      ).length
    )
      throw e;
    offline = true;
  }
  const shown = await open(
    [...raw].sort((a, b) => a.id - b.id),
    channelId,
  );
  if (gen !== generation || state.activeChannel !== channelId) return;
  // Keep anything the socket delivered while this request was in flight.
  const newest = shown[shown.length - 1]?.id ?? 0;
  const merged = [...shown, ...(state.messages[channelId] ?? []).filter((x) => x.id > newest && !x.pending)];
  const pending = await pendingFor(channelId, merged);
  if (gen !== generation || state.activeChannel !== channelId) return;
  set({ messages: { ...state.messages, [channelId]: [...merged, ...pending] } });
  const last = merged[merged.length - 1];
  if (last && !offline) markRead(channelId, last.id);
}

// ---- offline sending (outbox) ----

/** Queued and failed items of a channel as messages on screen, decrypted in memory (the queue itself holds ciphertext). */
async function pendingFor(channelId: string, shown: ShownMessage[]): Promise<ShownMessage[]> {
  if (!me || !ring || typeof indexedDB === "undefined") return [];
  try {
    return await readPending(me.id, ring, channelId, shown);
  } catch {
    return []; // storage unavailable (private mode): the channel still opens
  }
}

async function readPending(
  uid: string,
  ring: Keyring,
  channelId: string,
  shown: ShownMessage[],
): Promise<ShownMessage[]> {
  const box = outboxFor(uid);
  const out: ShownMessage[] = [];
  let n = 0;
  for (const q of await box.list({ guildId: state.activeGuild ?? undefined, channelId })) {
    // The server already has it (the response was lost): nothing is pending.
    if (shown.some((x) => x.clientId === q.clientId)) {
      await box.remove(q.clientId);
      continue;
    }
    const text = await ring.decrypt(channelId, { body: q.body, epoch: q.epoch, authorId: uid, clientId: q.clientId });
    out.push(pendingMessage(q, text, --n));
  }
  return out;
}

const pendingMessage = (q: QueuedMessage, text: string | null, id: number): ShownMessage => ({
  id,
  channelId: q.channelId,
  authorId: q.userId,
  body: q.body,
  replyTo: q.replyTo,
  createdAt: q.createdAt,
  editedAt: null,
  reactions: {},
  epoch: q.epoch,
  clientId: q.clientId,
  mentions: q.mentions ?? { users: [], roles: [], everyone: false },
  text,
  pending: q.state,
});

async function queueSend(
  guildId: string,
  channelId: string,
  text: string,
  enc: { body: string; epoch: number; clientId: string },
  replyTo: number | null,
  mentions?: MessageMentions,
): Promise<void> {
  if (!me) return;
  let q: QueuedMessage;
  try {
    q = await outboxFor(me.id).add({ ...enc, guildId, channelId, replyTo, mentions });
  } catch (e) {
    if (e instanceof OutboxError) throw new Error(translateDynamic(`pwa.outbox.${e.reason}`));
    throw e;
  }
  void registerOutboxSync(me.id);
  const list = state.messages[channelId] ?? [];
  const lowest = Math.min(0, ...list.map((x) => x.id));
  set({ messages: { ...state.messages, [channelId]: [...list, pendingMessage(q, text, lowest - 1)] } });
}

const patchPending = (clientId: string, fn: (m: ShownMessage) => ShownMessage | null) => {
  const next: Record<string, ShownMessage[]> = {};
  for (const [c, list] of Object.entries(state.messages))
    next[c] = list.flatMap((m) => (m.clientId === clientId && m.pending ? (fn(m) ?? []) : [m]));
  set({ messages: next });
};

/** Sends the queued messages of the open server, in order. Safe to call any time; one run at a time. */
export async function flushOutbox(): Promise<void> {
  const guildId = state.activeGuild;
  const r = ring;
  const uid = me?.id;
  if (!guildId || !r || !uid || typeof indexedDB === "undefined") return;
  const gen = generation;
  const box = outboxFor(uid);
  if (!(await box.list({ guildId })).some((i) => i.state === "queued")) return;
  await box.flush(
    {
      send: (i) =>
        guildApi.send(i.guildId, i.channelId, {
          body: i.body,
          epoch: i.epoch,
          clientId: i.clientId,
          replyTo: i.replyTo,
          mentions: i.mentions,
        }),
      // The key rotated while offline: open my own message with the retained old key, seal it with the current one.
      reencrypt: async (i) => {
        await r.load(i.channelId);
        const text = await r.decrypt(i.channelId, {
          body: i.body,
          epoch: i.epoch,
          authorId: uid,
          clientId: i.clientId,
        });
        if (text === null) return null;
        const enc = await r.encrypt(i.channelId, text, "text", i.clientId);
        return { ...i, body: enc.body, epoch: enc.epoch };
      },
      onSent: async (i, sent) => {
        if (gen !== generation) return;
        const [shown] = await open([sent as GuildMessage], i.channelId);
        const list = state.messages[i.channelId];
        if (!list) return;
        const rest = list.filter((x) => !(x.pending && x.clientId === i.clientId));
        const has = rest.some((x) => x.id === shown.id || x.clientId === shown.clientId);
        set({
          messages: { ...state.messages, [i.channelId]: has ? rest : [...rest, shown].slice(-MAX_LIVE_MESSAGES) },
        });
      },
    },
    { guildId },
  );
  if (gen !== generation) return;
  // Items the server refused show as failed; items still waiting (no connection) stay queued.
  for (const q of await box.list({ guildId }))
    if (q.state === "failed") patchPending(q.clientId, (m) => ({ ...m, pending: "failed" }));
}

/** "Retry" on a message that was not sent. */
export async function retryQueued(clientId: string): Promise<void> {
  if (!me) return;
  await outboxFor(me.id).retry(clientId);
  patchPending(clientId, (m) => ({ ...m, pending: "queued" }));
  await flushOutbox();
}

/** "Delete" on a message that was not sent. */
export async function deleteQueued(clientId: string): Promise<void> {
  if (!me) return;
  await outboxFor(me.id).remove(clientId);
  patchPending(clientId, () => null);
}

export async function loadOlder(channelId: string): Promise<boolean> {
  const guildId = state.activeGuild;
  const have = state.messages[channelId] ?? [];
  if (!guildId || !have.length) return false;
  const gen = generation;
  const raw = await guildApi.messages(guildId, channelId, have[0].id);
  if (!raw.length) return false;
  const older = await open(
    [...raw].sort((a, b) => a.id - b.id),
    channelId,
  );
  if (gen !== generation || state.activeChannel !== channelId) return false;
  set({ messages: { ...state.messages, [channelId]: [...older, ...(state.messages[channelId] ?? have)] } });
  return true;
}

/** Updates the badge at once, and tells the server at most every few seconds per channel (the latest id wins). */
function markRead(channelId: string, id: number): void {
  const guildId = state.activeGuild;
  const cur = state.structure?.channels.find((c) => c.id === channelId);
  if (!guildId || !state.structure || !cur) return;
  if (cur.lastReadId !== id || cur.unread !== 0 || cur.mentions !== 0) {
    set({
      structure: {
        ...state.structure,
        channels: state.structure.channels.map((c) =>
          c.id === channelId ? { ...c, lastReadId: id, unread: 0, mentions: 0 } : c,
        ),
      },
    });
  }
  const entry = reads.get(channelId) ?? { sent: cur.lastReadId, latest: 0 };
  reads.set(channelId, entry);
  entry.latest = Math.max(entry.latest, id);
  const flush = () => {
    entry.timer = undefined;
    if (entry.latest <= entry.sent || state.activeGuild !== guildId) return;
    entry.sent = entry.latest;
    entry.timer = setTimeout(flush, MARK_READ_EVERY);
    void guildApi.markRead(guildId, channelId, entry.sent).catch(() => {});
  };
  if (!entry.timer) flush();
}

/** Seals the current key for anyone who can see the channel but has none. Only holders of the key can do this. */
async function shareKeys(channelId: string, force = false): Promise<void> {
  if (!force && Date.now() - (sharedAt.get(channelId) ?? 0) < SHARE_KEYS_EVERY) return;
  sharedAt.set(channelId, Date.now());
  try {
    await ring?.shareWithKeyless(channelId);
  } catch (e) {
    if (e instanceof KeyChangedError) addKeyChanged(e.userId);
  }
}

async function onEvent(guildId: string, e: GuildEvent): Promise<void> {
  if (state.activeGuild !== guildId) return;
  guildHooks.event.forEach((h) => h(guildId, e));
  switch (e.type) {
    case "structure":
      return structureSync.schedule();
    case "member-join":
    case "member-leave":
      return rosterSync.schedule();
    case "rotated":
      if (e.channelId === state.activeChannel) await openChannel(e.channelId);
      return;
    case "member-nick": {
      if (!state.members.some((m) => m.userId === e.userId)) return;
      const nickname = typeof e.nickname === "string" && e.nickname ? e.nickname : null;
      const u = state.users[e.userId];
      set({
        members: state.members.map((m) => (m.userId === e.userId ? { ...m, nickname } : m)),
        users: u ? { ...state.users, [e.userId]: { ...u, nickname } } : state.users,
      });
      return;
    }
    case "message": {
      const channelId = e.message.channelId;
      announce(guildId, e.message);
      // Channels that are not open only get a badge; their messages are fetched when opened.
      if (channelId !== state.activeChannel) return bumpUnread(channelId, pingsMe(e.message));
      const [shown] = await open([e.message], channelId);
      if (state.activeChannel !== channelId || state.activeGuild !== guildId) return;
      // The server's copy replaces my "not sent yet" one (same clientId), whichever of the two arrives first.
      const before = state.messages[channelId] ?? [];
      const list = before.filter((x) => !(x.pending && x.clientId === shown.clientId));
      if (list.some((x) => x.id === shown.id || x.clientId === shown.clientId)) return;
      if (me && list.length !== before.length)
        void outboxFor(me.id)
          .remove(shown.clientId)
          .catch(() => {});
      set({ messages: { ...state.messages, [channelId]: insertById(list, shown).slice(-MAX_LIVE_MESSAGES) } });
      markRead(channelId, shown.id);
      if (me)
        void offlineStore(me.id)
          .putMessages(channelId, [e.message], guildId)
          .catch(() => {});
      return;
    }
    case "edit": {
      if (!state.messages[e.message.channelId]) return;
      const [shown] = await open([e.message], e.message.channelId);
      patchMessages(e.message.channelId, (list) => list.map((x) => (x.id === shown.id ? shown : x)));
      if (me)
        void offlineStore(me.id)
          .putMessages(e.message.channelId, [e.message], guildId)
          .catch(() => {});
      return;
    }
    case "delete":
      void unindexMessages(guildId, e.channelId, [e.id]);
      if (me)
        void offlineStore(me.id)
          .remove(e.channelId, [e.id])
          .catch(() => {});
      return patchMessages(e.channelId, (list) => list.filter((x) => x.id !== e.id));
    case "bulk-delete": {
      const gone = new Set(e.ids);
      void unindexMessages(guildId, e.channelId, e.ids);
      if (me)
        void offlineStore(me.id)
          .remove(e.channelId, e.ids)
          .catch(() => {});
      return patchMessages(e.channelId, (list) => list.filter((x) => !gone.has(x.id)));
    }
    case "message-removed":
      set({
        removals: [...state.removals, { channelId: e.channelId, id: e.id, reason: e.reason, at: Date.now() }].slice(
          -MAX_REMOVALS,
        ),
      });
      return;
    case "reports-open":
      return set({ reportsOpen: e.count });
    case "interaction-response":
      return set({
        botReplies: [
          ...state.botReplies,
          {
            id: e.id,
            botName: e.botName,
            command: e.command,
            channelId: e.channelId,
            content: e.content,
            at: Date.now(),
          },
        ].slice(-MAX_BOT_REPLIES),
        botNotice: null,
      });
    case "interaction-error":
      return set({ botNotice: { code: e.code, command: e.command, at: Date.now() } });
    case "interaction-sent":
      return set({ botNotice: null });
    case "member-timeout": {
      const until = typeof e.until === "number" && e.until > Date.now() ? e.until : null;
      set({
        members: state.members.map((m) => (m.userId === e.userId ? { ...m, timeoutUntil: until } : m)),
        ...(e.userId === me?.id && state.structure
          ? { structure: { ...state.structure, me: { ...state.structure.me, timeoutUntil: until } } }
          : {}),
      });
      // My permissions changed (or changed back): the structure carries the stripped value.
      if (e.userId === me?.id) structureSync.schedule();
      return;
    }
    case "seal-wanted": {
      // Someone's seal failed its check. Anyone holding the key seals it again; the person asking tries again shortly.
      if (e.channelId !== state.activeChannel) return;
      if (e.userId === me?.id) {
        if (sealRetry.has(e.channelId)) return;
        sealRetry.add(e.channelId);
        setTimeout(() => {
          sealRetry.delete(e.channelId);
          if (state.activeGuild === guildId && state.activeChannel === e.channelId) void openChannel(e.channelId);
        }, SEAL_RETRY_MS);
        return;
      }
      if (ring?.hasCurrentKey(e.channelId)) void shareKeys(e.channelId, true);
      return;
    }
    case "reactions":
      return patchMessages(e.channelId, (list) =>
        list.map((x) => (x.id === e.id ? { ...x, reactions: e.reactions as GuildMessage["reactions"] } : x)),
      );
    case "pins": {
      // Pins are fetched when the drawer opens; until then there is no list to patch.
      if (e.channelId !== state.activeChannel || !state.pins[e.channelId]) return;
      if (!e.pinned) return patchPins(e.channelId, (l) => l.filter((x) => x.id !== e.messageId));
      const known = state.messages[e.channelId]?.find((x) => x.id === e.messageId);
      if (known) {
        if (!state.pins[e.channelId]?.some((x) => x.id === known.id))
          patchPins(e.channelId, (l) => [...l, known].sort((a, b) => a.id - b.id));
      } else await fetchPins(e.channelId);
      return;
    }
    case "typing": {
      if (e.userId === me?.id) return;
      const now = Date.now();
      const fresh = Object.fromEntries(
        Object.entries(state.typing[e.channelId] ?? {}).filter(([, at]) => now - at < TYPING_TTL),
      );
      set({ typing: { [e.channelId]: { ...fresh, [e.userId]: now } } });
      return;
    }
  }
}

/** Changes a channel's loaded messages; does nothing for channels that are not loaded. */
function patchMessages(channelId: string, fn: (list: ShownMessage[]) => ShownMessage[]): void {
  const list = state.messages[channelId];
  const pinned = state.pins[channelId];
  set({
    ...(list ? { messages: { ...state.messages, [channelId]: fn(list) } } : {}),
    ...(pinned ? { pins: { ...state.pins, [channelId]: fn(pinned) } } : {}),
  });
}

function patchPins(channelId: string, fn: (list: ShownMessage[]) => ShownMessage[]): void {
  set({ pins: { ...state.pins, [channelId]: fn(state.pins[channelId] ?? []) } });
}

/** Sound and desktop notification for a message from someone else, decided by the notification resolver. */
function announce(guildId: string, m: GuildMessage): void {
  if (!me || m.authorId === me.id) return;
  const channel = state.structure?.channels.find((c) => c.id === m.channelId);
  const roles = state.structure?.me.roleIds ?? [];
  const focused = typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();
  void notifyGuildMessage({
    guildId,
    channelId: m.channelId,
    serverDefault: state.structure?.settings?.defaultNotifyLevel,
    title: `${shownName(state.users[m.authorId], "")} · #${channel?.name ?? ""}`.replace(/^ · /, ""),
    pings: {
      user: !!m.mentions?.users.includes(me.id),
      role: !!m.mentions?.roles.some((r) => roles.includes(r)),
      everyone: !!m.mentions?.everyone,
    },
    focusedHere: focused && state.activeChannel === m.channelId,
    getText: async () => {
      const r = ring;
      if (!r) return null;
      if (!r.hasCurrentKey(m.channelId)) await r.load(m.channelId).catch(() => {});
      const plain = await r.decrypt(m.channelId, m);
      return plain === null || !plain.startsWith("<rx:") ? plain : (await import("./rich")).richPreview(plain);
    },
    onClick: () => void openChannel(m.channelId),
  }).catch(() => {});
}

/** True when a message from someone else pings me: by id, by one of my roles, or @everyone. */
function pingsMe(m: GuildMessage): boolean {
  if (!me || m.authorId === me.id || !m.mentions) return false;
  const roles = state.structure?.me.roleIds ?? [];
  return m.mentions.everyone || m.mentions.users.includes(me.id) || m.mentions.roles.some((r) => roles.includes(r));
}

function bumpUnread(channelId: string, ping = false): void {
  if (!state.structure) return;
  set({
    structure: {
      ...state.structure,
      channels: state.structure.channels.map((c: ChannelInfo) =>
        c.id === channelId ? { ...c, unread: c.unread + 1, mentions: c.mentions + (ping ? 1 : 0) } : c,
      ),
    },
  });
}

// ---- actions ----

export async function sendMessage(
  channelId: string,
  text: string,
  replyTo: number | null = null,
  mentions?: MessageMentions,
  /** Disappearing message: the server deletes it after this many seconds. Never queued offline (the timer must start). */
  ttl?: number,
): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId || !ring) return;
  const gen = generation;
  const broke = await automodVerdict(state.structure, guildId, channelId, text);
  if (broke) throw new Error(translateDynamic(`guild.mod.automod.blocked.${broke}`));
  const enc = await ring.encrypt(channelId, text);
  const { body, epoch, clientId } = enc;
  let sent: GuildMessage;
  try {
    sent = await guildApi.send(guildId, channelId, {
      body,
      epoch,
      clientId,
      replyTo,
      mentions,
      ...(ttl ? { ttl } : {}),
    });
  } catch (e) {
    // No connection: keep the already encrypted message in the outbox; it goes out when we are back (plaintext is never queued).
    if ((e as { status?: number }).status === 0 && ttl) throw new Error(translateDynamic("guild.rich.offlineTtl"));
    if ((e as { status?: number }).status === 0) return queueSend(guildId, channelId, text, enc, replyTo, mentions);
    throw e;
  }
  void automodSent(state.structure, guildId, channelId, text);
  const [shown] = await open([sent], channelId);
  if (gen !== generation) return;
  const list = state.messages[channelId] ?? [];
  if (!list.some((x) => x.id === shown.id || x.clientId === shown.clientId))
    set({ messages: { ...state.messages, [channelId]: [...list, shown].slice(-MAX_LIVE_MESSAGES) } });
}

/** Runs `f` with the open server and its keys (attachments live in their own lazy module). */
export const withRing = <T>(f: (guildId: string, r: Keyring) => Promise<T>): Promise<T> =>
  state.activeGuild && ring ? f(state.activeGuild, ring) : Promise.reject(new Error("Not connected."));

/** Re-encrypts with the channel's current key (the message keeps its clientId, which is bound into the ciphertext). */
export async function editMessage(channelId: string, id: number, text: string): Promise<void> {
  const guildId = state.activeGuild;
  const orig = state.messages[channelId]?.find((x) => x.id === id);
  if (!guildId || !ring || !orig) return;
  const gen = generation;
  const broke = await automodVerdict(state.structure, guildId, channelId, text, true);
  if (broke) throw new Error(translateDynamic(`guild.mod.automod.blocked.${broke}`));
  const { body, epoch } = await ring.encrypt(channelId, text, "text", orig.clientId);
  const updated = await guildApi.edit(guildId, channelId, id, { body, epoch });
  if (gen !== generation) return;
  const [shown] = await open([updated], channelId);
  patchMessages(channelId, (list) => list.map((x) => (x.id === shown.id ? shown : x)));
}

/** Deletes a message (yours, or anyone's with manage-messages). A moderator may give a short reason, shown to the author. */
export async function deleteMessage(channelId: string, id: number, reason?: string): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  await guildApi.remove(guildId, channelId, id, reason);
  void unindexMessages(guildId, channelId, [id]);
  patchMessages(channelId, (list) => list.filter((x) => x.id !== id));
}

/** Moderator bulk delete (at most 25 ids). Returns how many the server deleted. */
export async function bulkDeleteMessages(channelId: string, ids: number[], reason?: string): Promise<number> {
  const guildId = state.activeGuild;
  if (!guildId) return 0;
  const res = await guildApi.bulkDelete(guildId, channelId, ids, reason);
  const gone = new Set(ids);
  void unindexMessages(guildId, channelId, ids);
  patchMessages(channelId, (list) => list.filter((x) => !gone.has(x.id)));
  return res.deleted;
}

/** Runs a slash command over the guild socket. False when the socket is down (nothing is queued). */
export function runCommand(
  botId: string,
  channelId: string,
  command: string,
  options: Record<string, unknown>,
): boolean {
  set({ botNotice: null });
  return socket?.sendInteract({ botId, channelId, command, options }) ?? false;
}
export const dismissBotReply = (id: string) => set({ botReplies: state.botReplies.filter((r) => r.id !== id) });
export const clearBotNotice = () => set({ botNotice: null });

export const dismissRemoval = (r: Removal) =>
  set({ removals: state.removals.filter((x) => !(x.channelId === r.channelId && x.id === r.id)) });

/** A moderator reads a report's ciphertext snapshot with the channel key (null when this device holds no key for that epoch). */
export async function openReportText(r: Report): Promise<string | null> {
  return ring ? ring.decryptSnapshot(r.channelId, { ...r.snapshot, authorId: r.author }) : null;
}

/** Shows or hides the open-report badge after a moderator handled one (the server also sends the count). */
export const setReportsOpen = (count: number) => set({ reportsOpen: count });

export async function toggleReaction(channelId: string, id: number, emoji: string): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  const reactions = await guildApi.react(guildId, channelId, id, emoji);
  patchMessages(channelId, (list) => list.map((x) => (x.id === id ? { ...x, reactions } : x)));
}

/** Pin or unpin depending on the current state, loading the list first if the drawer was never opened. */
export async function togglePin(channelId: string, id: number): Promise<void> {
  await loadPins(channelId);
  await setPinned(channelId, id, !state.pins[channelId]?.some((x) => x.id === id));
}

export async function setPinned(channelId: string, id: number, pinned: boolean): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  await (pinned ? guildApi.pin(guildId, channelId, id) : guildApi.unpin(guildId, channelId, id));
  if (!state.pins[channelId]) return;
  if (!pinned) return patchPins(channelId, (l) => l.filter((x) => x.id !== id));
  const known = state.messages[channelId]?.find((x) => x.id === id);
  if (known && !state.pins[channelId]?.some((x) => x.id === id))
    patchPins(channelId, (l) => [...l, known].sort((a, b) => a.id - b.id));
}

/** Fetches a channel's pins once, when the drawer opens; socket events and setPinned keep the list current after. */
export async function loadPins(channelId: string): Promise<void> {
  if (!state.pins[channelId]) await fetchPins(channelId);
}

async function fetchPins(channelId: string): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  const gen = generation;
  const raw = await guildApi.listPins(guildId, channelId);
  const shown = await open(
    [...raw].sort((a, b) => a.id - b.id),
    channelId,
  );
  if (gen !== generation) return;
  set({ pins: { ...state.pins, [channelId]: shown } });
}

/** Sets or clears a nickname (yours, or someone's you may manage) and shows it at once; the socket event confirms for others. */
export async function setNickname(userId: string, nickname: string | null): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  const res = await guildApi.setNickname(guildId, userId, nickname);
  if (state.activeGuild !== guildId) return;
  const next = res.nickname ?? null;
  const u = state.users[userId];
  set({
    members: state.members.map((m) => (m.userId === userId ? { ...m, nickname: next } : m)),
    users: u ? { ...state.users, [userId]: { ...u, nickname: next } } : state.users,
  });
}

export const sendTyping = (channelId: string) => socket?.sendTyping(channelId);
/** Self mute/deafen over the guild socket (never HTTP). Push-to-talk must not call this. */
export const sendVoiceSelf = (flags: VoiceFlags) => socket?.sendVoiceSelf(flags);
/** Declares or withdraws my camera/screen streams (and viewer rate reports) over the guild socket, coalesced under the 6 per 10 s limit. */
export const sendVoiceMedia = (msg: VoiceMediaMessage) => socket?.sendVoiceMedia(msg);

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
  const { seals, keyCheck } = await r.newChannelKey(channelId, [self]);
  const guild = await guildApi.create({
    id,
    name,
    channel: { id: channelId, name: firstChannelName, type: "text", seals, keyCheck },
  });
  set({ guilds: [...state.guilds, guild] });
  return guild.id;
}

export async function createChannel(
  name: string,
  opts: { categoryId?: string | null; isPrivate?: boolean; topic?: string; type?: "text" | "voice" } = {},
): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId || !ring) return;
  const id = crypto.randomUUID();
  // Everyone who can see a new channel gets its first key at creation; a private channel starts with only the creator.
  const recipients = opts.isPrivate
    ? [state.users[me!.id]].filter(Boolean)
    : Object.values(state.users).filter((u) => u.x25519 && u.ed25519);
  const { seals, keyCheck } = await ring.newChannelKey(id, recipients);
  await guildApi.createChannel(guildId, { id, name, type: "text", seals, keyCheck, ...opts });
  set({ structure: await guildApi.structure(guildId) });
}

/** After a kick or ban, or when someone loses access, issue a new key so they cannot read what comes next. */
export async function rotateKeys(channelId: string): Promise<void> {
  await ring?.rotate(channelId);
  set({ waitingForKeys: { ...state.waitingForKeys, [channelId]: false } });
}

export async function kickMember(userId: string, reason?: string): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  const res = await guildApi.kick(guildId, userId, reason);
  if (res.rotationNeeded) await rotatePending();
  rosterSync.schedule();
}

/** Bans (with an optional reason and a purge of the last 0/1/24 hours) and rotates keys. Returns the purge result. */
export async function banMember(userId: string, opts: { reason?: string; purgeHours?: 0 | 1 | 24 } = {}) {
  const guildId = state.activeGuild;
  if (!guildId) throw new Error("No server open.");
  const res = await guildApi.ban(guildId, { userId, ...opts });
  await rotatePending();
  rosterSync.schedule();
  return res;
}

export async function timeoutMember(userId: string, minutes: number, reason?: string): Promise<number> {
  const guildId = state.activeGuild;
  if (!guildId) return 0;
  const res = await guildApi.timeout(guildId, userId, { minutes, ...(reason ? { reason } : {}) });
  set({ members: state.members.map((m) => (m.userId === userId ? { ...m, timeoutUntil: res.until } : m)) });
  return res.until;
}

export async function liftTimeout(userId: string): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  await guildApi.untimeout(guildId, userId);
  set({ members: state.members.map((m) => (m.userId === userId ? { ...m, timeoutUntil: null } : m)) });
}

/**
 * Rotates the key of every channel the server marked `rotatePending` (someone lost access), using the fresh structure.
 * Called after kick, ban, and role or override edits that return `rotationNeeded`. Channels this device holds no key for are skipped.
 */
export async function rotatePending(): Promise<void> {
  const guildId = state.activeGuild;
  if (!guildId) return;
  let structure: Structure;
  try {
    structure = await guildApi.structure(guildId);
  } catch (e) {
    return fail(e);
  }
  if (state.activeGuild === guildId) set({ structure });
  for (const c of structure.channels) {
    if (c.type === "voice" || !c.rotatePending) continue;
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
  // No longer a member: the saved copy of this server's messages goes with it.
  if (me && state.structure && state.activeGuild === guildId)
    void offlineStore(me.id)
      .clearChannels(state.structure.channels.map((c) => c.id))
      .catch(() => {});
  if (state.activeGuild === guildId) {
    closing(guildId);
    generation++;
    dropBackgroundWork();
    socket?.close();
    socket = null;
    ring = null;
    set({
      activeGuild: null,
      activeChannel: null,
      structure: null,
      members: [],
      users: {},
      messages: {},
      typing: {},
      pins: {},
    });
  }
  set({ guilds: state.guilds.filter((g) => g.id !== guildId) });
}

export async function refreshStructure(): Promise<void> {
  const g = state.activeGuild;
  if (g) set({ structure: await guildApi.structure(g) });
}

/** Read-only view of the current state for non-React callers (the voice store). */
export const guildSnapshot = () => state;
