import { idb } from "./db";

/**
 * One-shot Background Sync (docs/PHASE9_PLAN.md 9.8). Queueing a message registers the tag `relay-outbox`; Chromium wakes
 * the service worker when the connection returns, even with the app closed, and it sends the queue from the same
 * IndexedDB store. Feature-detected; other browsers send on the next open or the `online` event. No periodic sync.
 */
export const SYNC_TAG = "relay-outbox";

type SyncReg = ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } };

/** The person the service worker may send for (their id only; it is not a secret). */
export async function publishUserId(userId: string): Promise<void> {
  await idb().put("kv", [{ k: "uid", v: userId }]);
}

export async function registerOutboxSync(userId: string): Promise<void> {
  try {
    await publishUserId(userId);
    if (!("serviceWorker" in navigator)) return;
    const reg = (await navigator.serviceWorker.ready) as SyncReg;
    await reg.sync?.register(SYNC_TAG);
  } catch {
    // no Background Sync here: the app sends on its own when it is open
  }
}
