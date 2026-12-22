import type { KeyBundle } from "../../shared/types/authV2";
import type { SessionIdentity } from "../../shared/crypto/keys";

/**
 * The signed-in user's identity: non-extractable private CryptoKeys (memory + IndexedDB, so a reload keeps them without
 * the password) and the sealed key bundle from the server (ciphertext, kept for password changes). The wrapKey itself is
 * never stored: it exists only inside authV2.ts while a sign-in or password change runs.
 */

const DB = "relay-identity";
const STORE = "identity";
const ROW = "me";

interface Row {
  id: string;
  identity: SessionIdentity;
  bundle: KeyBundle;
}

let memory: { identity: SessionIdentity; bundle: KeyBundle } | null = null;

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}

export async function saveIdentity(identity: SessionIdentity, bundle: KeyBundle): Promise<void> {
  memory = { identity, bundle };
  await run("readwrite", (s) => s.put({ id: ROW, identity, bundle } satisfies Row));
}

export async function loadIdentity(): Promise<{ identity: SessionIdentity; bundle: KeyBundle } | null> {
  if (memory) return memory;
  const row = (await run("readonly", (s) => s.get(ROW))) as Row | undefined;
  if (!row) return null;
  memory = { identity: row.identity, bundle: row.bundle };
  return memory;
}

export async function clearIdentity(): Promise<void> {
  memory = null;
  await run("readwrite", (s) => s.delete(ROW));
}
