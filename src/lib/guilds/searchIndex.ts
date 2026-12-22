import { settingsStore } from "../settingsStore";
import { richPreview } from "./rich";
import type { MessageMentions } from "../../../shared/types/guilds";
import type { IndexedMessage } from "./searchQuery";
import { hasPasscode } from "../passcode";
import { currentSealKey, openJson, sealJson, type Sealed } from "../offline/seal";

/**
 * Local message search index: decrypted messages this device has already shown, kept in IndexedDB on this
 * device only (never sent anywhere), capped, and erased on logout or when the setting is turned off.
 */
export const MAX_INDEXED = 50_000;
const DB_NAME = "relay-search";
const STORE = "messages";

/** Small storage seam so the logic is testable without IndexedDB. */
export interface IndexStorage {
  put(docs: IndexedMessage[]): Promise<void>;
  /** Visit every message of one server (cursor order is not meaningful). */
  scan(guildId: string, visit: (m: IndexedMessage) => void): Promise<void>;
  count(): Promise<number>;
  /** Delete these messages of one channel (moderator removals). */
  remove(guildId: string, channelId: string, ids: number[]): Promise<void>;
  /** Delete the `n` oldest messages by createdAt. */
  evictOldest(n: number): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryStorage implements IndexStorage {
  readonly map = new Map<string, IndexedMessage>();
  private key = (m: IndexedMessage) => `${m.guildId}\u0000${m.channelId}\u0000${m.id}`;
  async put(docs: IndexedMessage[]) {
    for (const d of docs) this.map.set(this.key(d), d);
  }
  async scan(guildId: string, visit: (m: IndexedMessage) => void) {
    for (const m of this.map.values()) if (m.guildId === guildId) visit(m);
  }
  async count() {
    return this.map.size;
  }
  async remove(guildId: string, channelId: string, ids: number[]) {
    for (const id of ids) this.map.delete(`${guildId}\u0000${channelId}\u0000${id}`);
  }
  async evictOldest(n: number) {
    const old = [...this.map.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt).slice(0, n);
    for (const [k] of old) this.map.delete(k);
  }
  async clear() {
    this.map.clear();
  }
}

/** What a sealed index row keeps in the clear: only what the keys and the eviction order need. */
interface SealedRow {
  guildId: string;
  channelId: string;
  id: number;
  createdAt: number;
  sealed: Sealed;
}
type Secret = Pick<IndexedMessage, "authorId" | "text" | "mentions">;
const rowAad = (r: { guildId: string; channelId: string; id: number }) => `${r.guildId}|${r.channelId}|${r.id}`;

/** With an app passcode the message text, author and mentions are sealed with the passcode key (docs/PHASE9_PLAN.md 9.2). */
export async function sealDoc(d: IndexedMessage, key: CryptoKey): Promise<SealedRow> {
  const secret: Secret = { authorId: d.authorId, text: d.text, mentions: d.mentions };
  return {
    guildId: d.guildId,
    channelId: d.channelId,
    id: d.id,
    createdAt: d.createdAt,
    sealed: await sealJson(key, secret, rowAad(d)),
  };
}
export async function openDoc(row: IndexedMessage | SealedRow, key: CryptoKey | null): Promise<IndexedMessage | null> {
  if (!("sealed" in row)) return row;
  if (!key) return null;
  const s = await openJson<Secret>(key, row.sealed, rowAad(row));
  return s ? { guildId: row.guildId, channelId: row.channelId, id: row.id, createdAt: row.createdAt, ...s } : null;
}

const wrap = <T>(r: IDBRequest<T>) =>
  new Promise<T>((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
const done = (tx: IDBTransaction) =>
  new Promise<void>((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = tx.onabort = () => rej(tx.error);
  });

export class IdbStorage implements IndexStorage {
  private dbp: Promise<IDBDatabase> | null = null;
  private db() {
    return (this.dbp ??= new Promise<IDBDatabase>((res, rej) => {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => {
        const s = open.result.createObjectStore(STORE, { keyPath: ["guildId", "channelId", "id"] });
        s.createIndex("createdAt", "createdAt");
      };
      open.onsuccess = () => {
        // Let another tab's logout/wipe delete the database instead of being blocked by this connection.
        open.result.onversionchange = () => {
          open.result.close();
          this.dbp = null;
        };
        res(open.result);
      };
      open.onerror = () => rej(open.error);
    }).catch((e) => {
      this.dbp = null;
      throw e;
    }));
  }
  private passcodeSet = hasPasscode;
  async put(docs: IndexedMessage[]) {
    let rows: (IndexedMessage | SealedRow)[] = docs;
    if (this.passcodeSet()) {
      const key = currentSealKey();
      if (!key) return; // locked: nothing is written, and never in the clear
      rows = await Promise.all(docs.map((d) => sealDoc(d, key)));
    }
    const tx = (await this.db()).transaction(STORE, "readwrite");
    for (const d of rows) tx.objectStore(STORE).put(d);
    await done(tx);
  }
  async scan(guildId: string, visit: (m: IndexedMessage) => void) {
    const store = (await this.db()).transaction(STORE).objectStore(STORE);
    // Array keys sort after strings and numbers, so [guildId, []] is the upper bound of this server.
    const rows = await wrap(store.getAll(IDBKeyRange.bound([guildId], [guildId, []])));
    const key = currentSealKey();
    for (const r of rows as (IndexedMessage | SealedRow)[]) {
      const doc = await openDoc(r, key);
      if (doc) visit(doc);
    }
  }
  async count() {
    return wrap((await this.db()).transaction(STORE).objectStore(STORE).count());
  }
  async remove(guildId: string, channelId: string, ids: number[]) {
    const tx = (await this.db()).transaction(STORE, "readwrite");
    for (const id of ids) tx.objectStore(STORE).delete([guildId, channelId, id]);
    await done(tx);
  }
  async evictOldest(n: number) {
    const tx = (await this.db()).transaction(STORE, "readwrite");
    const cursor = tx.objectStore(STORE).index("createdAt").openKeyCursor();
    let left = n;
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c || left-- <= 0) return;
      tx.objectStore(STORE).delete(c.primaryKey);
      c.continue();
    };
    await done(tx);
  }
  async clear() {
    const tx = (await this.db()).transaction(STORE, "readwrite");
    tx.objectStore(STORE).clear();
    await done(tx);
  }
  async close() {
    if (this.dbp) (await this.dbp.catch(() => null))?.close();
    this.dbp = null;
  }
}

export interface IncomingMessage {
  id: number;
  authorId: string;
  text: string;
  createdAt: number;
  mentions: MessageMentions;
}

/** Writes new messages and keeps the index under its cap. */
export class SearchIndex {
  private size: number | null = null;
  constructor(
    readonly storage: IndexStorage,
    private readonly max = MAX_INDEXED,
  ) {}

  async add(guildId: string, channelId: string, msgs: IncomingMessage[]): Promise<void> {
    const docs: IndexedMessage[] = msgs
      .filter((m) => m.text.length > 0)
      .map((m) => ({
        guildId,
        channelId,
        id: m.id,
        authorId: m.authorId,
        text: richPreview(m.text),
        createdAt: m.createdAt,
        mentions: m.mentions,
      }));
    if (!docs.length) return;
    await this.storage.put(docs);
    this.size = await this.storage.count();
    if (this.size > this.max) {
      await this.storage.evictOldest(this.size - this.max);
      this.size = this.max;
    }
  }

  scan(guildId: string, visit: (m: IndexedMessage) => void) {
    return this.storage.scan(guildId, visit);
  }

  /** Forget messages that were deleted or removed, so a search can never show text the server has dropped. */
  async remove(guildId: string, channelId: string, ids: number[]): Promise<void> {
    if (!ids.length) return;
    await this.storage.remove(guildId, channelId, ids);
    this.size = null;
  }

  async wipe() {
    this.size = 0;
    await this.storage.clear();
  }
}

let shared: { index: SearchIndex; idb: IdbStorage } | null = null;
function runtime() {
  if (!shared) {
    const idb = new IdbStorage();
    shared = { index: new SearchIndex(idb), idb };
  }
  return shared.index;
}

export const searchIndexEnabled = () => settingsStore().resolved().searchIndexEnabled?.value !== false;
export const getSearchIndex = runtime;

/** Add messages this device just showed. Does nothing (and never throws) when indexing is off or IndexedDB is unavailable. */
export async function indexMessages(guildId: string, channelId: string, msgs: IncomingMessage[]): Promise<void> {
  if (!searchIndexEnabled() || typeof indexedDB === "undefined") return;
  try {
    await runtime().add(guildId, channelId, msgs);
  } catch {
    // private mode or quota: search just has less to look through
  }
}

/** Drop deleted or removed messages from the local index. Never throws; works even when indexing is off (harmless). */
export async function unindexMessages(guildId: string, channelId: string, ids: number[]): Promise<void> {
  if (typeof indexedDB === "undefined" || !ids.length) return;
  try {
    await runtime().remove(guildId, channelId, ids);
  } catch {
    // nothing to remove from
  }
}

/** Erase the whole index (logout, or indexing turned off). Safe to call when nothing exists. */
export async function wipeSearchIndex(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    if (shared) await shared.idb.close();
    shared = null;
    await new Promise<void>((res) => {
      const r = indexedDB.deleteDatabase(DB_NAME);
      r.onsuccess = r.onerror = r.onblocked = () => res();
    });
  } catch {
    // ignore
  }
}
