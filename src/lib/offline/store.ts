import type { GuildMessage, MessageMentions } from "../../../shared/types/guilds";
import { passcodeFor } from "../passcode";
import { settingsStore } from "../settingsStore";
import { idb, type Backend } from "./db";
import { currentSealKey, openJson, sealJson, type Sealed } from "./seal";

/**
 * Offline reading (docs/PHASE9_PLAN.md 9.2): the ciphertext rows exactly as the server sent them, never plaintext.
 * Caps: 200 messages per channel, 20 channels, per signed-in user. Rows are whitelisted field by field, so a decrypted
 * `text` that rides along on an in-memory message can never reach disk. With an app passcode set, every row is sealed
 * with the passcode-derived key (memory only while unlocked); a locked app reads and writes nothing.
 */
export const MAX_PER_CHANNEL = 200;
export const MAX_CHANNELS = 20;

/** The only fields that are ever written. */
export interface CachedMessage {
  id: number;
  channelId: string;
  authorId: string;
  body: string;
  replyTo: number | null;
  createdAt: number;
  editedAt: number | null;
  epoch: number;
  clientId: string;
  mentions: MessageMentions;
}

interface Row {
  k: string;
  u: string;
  c: string;
  id: number;
  seen: number;
  msg?: CachedMessage;
  sealed?: Sealed;
}
interface ChanIndex {
  k: string;
  list: { c: string; seen: number }[];
}

export interface StoreEnv {
  userId: string;
  enabled: () => boolean;
  passcodeSet: () => boolean;
  key: () => CryptoKey | null;
  now?: () => number;
}

const rowKey = (u: string, c: string, id: number) => `${u}|${c}|${String(id).padStart(12, "0")}`;
const chanPrefix = (u: string, c: string) => `${u}|${c}|`;

export function pick(m: GuildMessage): CachedMessage {
  return {
    id: m.id,
    channelId: m.channelId,
    authorId: m.authorId,
    body: m.body,
    replyTo: m.replyTo ?? null,
    createdAt: m.createdAt,
    editedAt: m.editedAt ?? null,
    epoch: m.epoch,
    clientId: m.clientId,
    mentions: m.mentions,
  };
}

/** What a cached row becomes again: a normal message with no reactions (those are refetched when online). */
const revive = (c: CachedMessage): GuildMessage => ({ ...c, reactions: {} });

export class OfflineStore {
  constructor(
    private backend: Backend,
    private env: StoreEnv,
  ) {}

  private now = () => (this.env.now ?? Date.now)();
  private get u() {
    return this.env.userId;
  }
  /** Writable: switched on, and (when a passcode is set) unlocked so rows can be sealed. */
  private writable() {
    return this.env.enabled() && (!this.env.passcodeSet() || !!this.env.key());
  }

  async putMessages(channelId: string, msgs: GuildMessage[]): Promise<void> {
    if (!this.writable()) return;
    // Webhook and bot posts are plaintext by design: never copy them to disk.
    const keep = msgs.filter((m) => m.epoch !== 0 && !m.plain && typeof m.body === "string");
    if (!keep.length) return;
    const key = this.env.passcodeSet() ? this.env.key() : null;
    const seen = this.now();
    const rows: Row[] = [];
    for (const m of keep) {
      const msg = pick(m);
      const base = { k: rowKey(this.u, channelId, m.id), u: this.u, c: channelId, id: m.id, seen };
      rows.push(key ? { ...base, sealed: await sealJson(key, msg) } : { ...base, msg });
    }
    await this.backend.put("msgs", rows);
    await this.trim(channelId, seen);
  }

  private async trim(channelId: string, seen: number): Promise<void> {
    const mine = await this.backend.all<Row>("msgs", chanPrefix(this.u, channelId));
    if (mine.length > MAX_PER_CHANNEL)
      await this.backend.delete(
        "msgs",
        mine.slice(0, mine.length - MAX_PER_CHANNEL).map((r) => r.k),
      );
    const idxKey = "chans:" + this.u;
    const idx = (await this.backend.get<ChanIndex>("kv", idxKey)) ?? { k: idxKey, list: [] };
    idx.list = [{ c: channelId, seen }, ...idx.list.filter((x) => x.c !== channelId)].sort((a, b) => b.seen - a.seen);
    for (const old of idx.list.splice(MAX_CHANNELS)) await this.dropChannelRows(old.c);
    await this.backend.put("kv", [idx]);
  }

  private async dropChannelRows(channelId: string) {
    const rows = await this.backend.all<Row>("msgs", chanPrefix(this.u, channelId));
    await this.backend.delete(
      "msgs",
      rows.map((r) => r.k),
    );
  }

  /** Cached messages of one channel, oldest first. A locked (sealed) store returns nothing. */
  async getMessages(channelId: string): Promise<GuildMessage[]> {
    if (!this.env.enabled()) return [];
    const rows = await this.backend.all<Row>("msgs", chanPrefix(this.u, channelId));
    const out: GuildMessage[] = [];
    const key = this.env.key();
    for (const r of rows) {
      if (r.msg) out.push(revive(r.msg));
      else if (r.sealed && key) {
        const m = await openJson<CachedMessage>(key, r.sealed);
        if (m) out.push(revive(m));
      }
    }
    return out.sort((a, b) => a.id - b.id);
  }

  async remove(channelId: string, ids: number[]): Promise<void> {
    await this.backend.delete(
      "msgs",
      ids.map((id) => rowKey(this.u, channelId, id)),
    );
  }

  async clearChannels(channelIds: string[]): Promise<void> {
    for (const c of channelIds) await this.dropChannelRows(c);
    const idxKey = "chans:" + this.u;
    const idx = await this.backend.get<ChanIndex>("kv", idxKey);
    if (idx) await this.backend.put("kv", [{ ...idx, list: idx.list.filter((x) => !channelIds.includes(x.c)) }]);
  }

  /** Rows, bytes (JSON length, an estimate), for the About panel. */
  async stats(): Promise<{ rows: number; bytes: number }> {
    const rows = await this.backend.all<Row>("msgs", this.u + "|");
    return { rows: rows.length, bytes: rows.reduce((n, r) => n + JSON.stringify(r).length, 0) };
  }
}

let shared: { userId: string; store: OfflineStore } | null = null;
/** The store for the signed-in person, wired to the offlineCache setting, the passcode and the in-memory seal key. */
export function offlineStore(userId: string): OfflineStore {
  if (shared?.userId !== userId)
    shared = {
      userId,
      store: new OfflineStore(idb(), {
        userId,
        enabled: offlineCacheOn,
        passcodeSet: () => !!passcodeFor(userId),
        key: currentSealKey,
      }),
    };
  return shared.store;
}
export const offlineCacheOn = () =>
  typeof indexedDB !== "undefined" && settingsStore().resolved().offlineCache?.value !== false;
