import { deleteOfflineDb, idb } from "./db";

/** "Clear offline data": the message cache and temp share files. Unsent messages in the outbox are kept. True when done. */
export async function clearOfflineCache(): Promise<boolean> {
  if (typeof indexedDB === "undefined") return true;
  try {
    const db = idb();
    await db.clear("msgs");
    await db.clear("share");
    const idx = await db.all<{ k: string }>("kv", "chans:");
    await db.delete(
      "kv",
      idx.map((r) => r.k),
    );
    return true;
  } catch {
    return false;
  }
}

/** Sign out, "sign out everywhere", session revoked: the whole offline database goes, queue included. */
export async function wipeAllOffline(): Promise<void> {
  await deleteOfflineDb();
}

/**
 * The passcode was set, changed or removed: cached rows and the search index were written under the old protection
 * (or none), so they are erased and rebuilt as messages are seen again.
 */
export async function onPasscodeChanged(): Promise<void> {
  await clearOfflineCache();
  const m = await import("../guilds/searchIndex");
  await m.wipeSearchIndex();
}
