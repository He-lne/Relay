/**
 * "My GIFs and stickers": pictures saved on this device only (IndexedDB). Sending one seals and uploads it to the
 * channel you are in, like any other attachment, so nothing about your library is shared with the server.
 */
export type LibraryKind = "gif" | "sticker";
export interface LibraryItem {
  id: string;
  kind: LibraryKind;
  blob: Blob;
  mime: string;
  w: number;
  h: number;
  name: string;
  at: number;
}
export const LIBRARY_MAX = 80;

const DB = "relay-library";
const STORE = "items";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = f(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function listLibrary(kind?: LibraryKind): Promise<LibraryItem[]> {
  try {
    const all = await run("readonly", (s) => s.getAll() as IDBRequest<LibraryItem[]>);
    return all.filter((x) => !kind || x.kind === kind).sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

export async function saveToLibrary(item: Omit<LibraryItem, "id" | "at">): Promise<LibraryItem> {
  const all = await listLibrary();
  if (all.length >= LIBRARY_MAX) throw new Error("libraryFull");
  const full: LibraryItem = { ...item, id: crypto.randomUUID(), at: Date.now() };
  await run("readwrite", (s) => s.put(full));
  return full;
}

export const removeFromLibrary = (id: string) => run("readwrite", (s) => s.delete(id)).then(() => undefined);
