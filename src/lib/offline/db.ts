/**
 * The one IndexedDB database of the offline features (docs/PHASE9_PLAN.md 9.2, 9.3, 9.9). Behind a small seam so the
 * logic is testable without IndexedDB. public/sw.js opens the same database (same name, version and stores): keep the
 * two in step.
 *
 *   msgs    ciphertext rows of recent messages (optionally sealed with the passcode key)
 *   outbox  queued, already encrypted messages (plain ciphertext: the service worker has no key to read a sealed one)
 *   kv      small non-secret values shared with the service worker (strings, quiet hours, badge count, user id)
 *   share   files handed to the share target, deleted after 10 minutes
 */
export const DB_NAME = "relay-offline";
export const DB_VERSION = 1;
export const STORES = { msgs: "k", outbox: "clientId", kv: "k", share: "id" } as const;
export type StoreName = keyof typeof STORES;

export interface Backend {
  get<T>(store: StoreName, key: string): Promise<T | undefined>;
  put(store: StoreName, values: object[]): Promise<void>;
  delete(store: StoreName, keys: string[]): Promise<void>;
  /** Every row whose key starts with `prefix` (all rows for ""), in key order. */
  all<T>(store: StoreName, prefix?: string): Promise<T[]>;
  clear(store: StoreName): Promise<void>;
}

export class MemoryBackend implements Backend {
  readonly data: Record<StoreName, Map<string, object>> = {
    msgs: new Map(),
    outbox: new Map(),
    kv: new Map(),
    share: new Map(),
  };
  async get<T>(store: StoreName, key: string) {
    const v = this.data[store].get(key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async put(store: StoreName, values: object[]) {
    for (const v of values) this.data[store].set((v as Record<string, string>)[STORES[store]], structuredClone(v));
  }
  async delete(store: StoreName, keys: string[]) {
    for (const k of keys) this.data[store].delete(k);
  }
  async all<T>(store: StoreName, prefix = "") {
    return [...this.data[store].entries()]
      .filter(([k]) => k.startsWith(prefix))
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([, v]) => structuredClone(v) as T);
  }
  async clear(store: StoreName) {
    this.data[store].clear();
  }
}

const wrap = <T>(r: IDBRequest<T>) =>
  new Promise<T>((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
const finish = (tx: IDBTransaction) =>
  new Promise<void>((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = tx.onabort = () => rej(tx.error);
  });

export class IdbBackend implements Backend {
  private dbp: Promise<IDBDatabase> | null = null;
  private db() {
    return (this.dbp ??= new Promise<IDBDatabase>((res, rej) => {
      const open = indexedDB.open(DB_NAME, DB_VERSION);
      open.onupgradeneeded = () => {
        for (const [name, keyPath] of Object.entries(STORES))
          if (!open.result.objectStoreNames.contains(name)) open.result.createObjectStore(name, { keyPath });
      };
      open.onsuccess = () => {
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
  async get<T>(store: StoreName, key: string) {
    return (await wrap((await this.db()).transaction(store).objectStore(store).get(key))) as T | undefined;
  }
  async put(store: StoreName, values: object[]) {
    const tx = (await this.db()).transaction(store, "readwrite");
    for (const v of values) tx.objectStore(store).put(v);
    await finish(tx);
  }
  async delete(store: StoreName, keys: string[]) {
    const tx = (await this.db()).transaction(store, "readwrite");
    for (const k of keys) tx.objectStore(store).delete(k);
    await finish(tx);
  }
  async all<T>(store: StoreName, prefix = "") {
    const os = (await this.db()).transaction(store).objectStore(store);
    const range = prefix ? IDBKeyRange.bound(prefix, prefix + "\uffff") : undefined;
    return (await wrap(os.getAll(range))) as T[];
  }
  async clear(store: StoreName) {
    const tx = (await this.db()).transaction(store, "readwrite");
    tx.objectStore(store).clear();
    await finish(tx);
  }
  async close() {
    if (this.dbp) (await this.dbp.catch(() => null))?.close();
    this.dbp = null;
  }
}

let shared: IdbBackend | null = null;
export const idb = (): IdbBackend => (shared ??= new IdbBackend());

/** Delete the whole database (sign out, clear offline data). Never throws. */
export async function deleteOfflineDb(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    // Empty every store first, so the data is gone even if the delete stays blocked by another open connection.
    const be = shared ?? new IdbBackend();
    for (const store of Object.keys(STORES) as StoreName[]) await be.clear(store).catch(() => {});
    await be.close();
    shared = null;
    await new Promise<void>((res) => {
      const r = indexedDB.deleteDatabase(DB_NAME);
      // Blocked means another tab still holds a connection (the service worker closes its own on versionchange):
      // keep waiting for success, but never forever.
      const t = setTimeout(res, 5000);
      r.onsuccess = r.onerror = () => {
        clearTimeout(t);
        res();
      };
    });
  } catch {
    // ignore
  }
}
