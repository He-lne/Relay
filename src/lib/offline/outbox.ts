import type { MessageMentions } from "../../../shared/types/guilds";
import { idb, type Backend } from "./db";

/**
 * Offline sending (docs/PHASE9_PLAN.md 9.3, R9): messages written without a connection are encrypted first and queued
 * as ciphertext with their `clientId` (bound into the ciphertext, and the server dedupes on it, so a replay after a lost
 * response stores one message). Plaintext is never queued. The queue is plain ciphertext on purpose: the service
 * worker's Background Sync (public/sw.js) has no key and flushes it as it is.
 */
export const OUTBOX_MAX = 50;
export const OUTBOX_MAX_AGE_MS = 7 * 24 * 3600_000;
export const OUTBOX_MAX_BYTES = 32 * 1024;
export const FLUSH_SPACING_MS = 250;

export interface QueuedMessage {
  clientId: string;
  userId: string;
  guildId: string;
  channelId: string;
  body: string;
  epoch: number;
  replyTo: number | null;
  mentions?: MessageMentions;
  createdAt: number;
  state: "queued" | "failed";
  error?: string;
}

export class OutboxError extends Error {
  constructor(readonly reason: "full" | "too_large" | "storage") {
    super(
      reason === "full"
        ? "The outbox is full."
        : reason === "storage"
          ? "There is no room left on this device to queue the message."
          : "That message is too large to queue.",
    );
  }
}

export interface FlushDeps {
  /** POST one queued message. Throws an error with a numeric `status` (0 = no connection). */
  send(item: QueuedMessage): Promise<unknown>;
  /** The server refused the key epoch (409): the item re-encrypted with the current key, or null when that is impossible. */
  reencrypt(item: QueuedMessage): Promise<QueuedMessage | null>;
  onSent?(item: QueuedMessage, sent: unknown): void | Promise<void>;
  wait?(ms: number): Promise<void>;
}

const statusOf = (e: unknown): number =>
  e && typeof e === "object" && "status" in e ? Number((e as { status: unknown }).status) : 0;

export class Outbox {
  private flushing: Promise<number> | null = null;
  constructor(
    private backend: Backend,
    private userId: string,
    private now: () => number = Date.now,
  ) {}

  /** This person's items, oldest first. Items older than 7 days are dropped here. */
  async list(where: { guildId?: string; channelId?: string } = {}): Promise<QueuedMessage[]> {
    const all = (await this.backend.all<QueuedMessage>("outbox")).filter((i) => i.userId === this.userId);
    const old = all.filter((i) => this.now() - i.createdAt > OUTBOX_MAX_AGE_MS);
    if (old.length)
      await this.backend.delete(
        "outbox",
        old.map((i) => i.clientId),
      );
    return all
      .filter((i) => !old.includes(i))
      .filter(
        (i) => (!where.guildId || i.guildId === where.guildId) && (!where.channelId || i.channelId === where.channelId),
      )
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  async add(
    item: Omit<QueuedMessage, "userId" | "state" | "createdAt"> & { createdAt?: number },
  ): Promise<QueuedMessage> {
    if (item.body.length > OUTBOX_MAX_BYTES) throw new OutboxError("too_large");
    if ((await this.list()).length >= OUTBOX_MAX) throw new OutboxError("full");
    const row: QueuedMessage = {
      ...item,
      userId: this.userId,
      state: "queued",
      createdAt: item.createdAt ?? this.now(),
    };
    try {
      await this.backend.put("outbox", [row]);
    } catch {
      // Quota exceeded or storage blocked: refuse with a reason the composer can show, so the typed text is kept.
      throw new OutboxError("storage");
    }
    return row;
  }

  async remove(clientId: string): Promise<void> {
    await this.backend.delete("outbox", [clientId]);
  }

  async update(item: QueuedMessage): Promise<void> {
    await this.backend.put("outbox", [item]);
  }

  async markFailed(clientId: string, error: string): Promise<void> {
    const row = await this.backend.get<QueuedMessage>("outbox", clientId);
    if (row) await this.backend.put("outbox", [{ ...row, state: "failed", error }]);
  }

  /** "Retry" on a failed item: back to queued (the caller then flushes). */
  async retry(clientId: string): Promise<void> {
    const row = await this.backend.get<QueuedMessage>("outbox", clientId);
    if (row) await this.backend.put("outbox", [{ ...row, state: "queued", error: undefined }]);
  }

  /**
   * Sends the queue in order, one at a time with 250 ms between sends (slow mode, rate limits and automod still apply).
   * Stops quietly when there is no connection, the session ended, or the server says to slow down; an item the server
   * refuses for good stays visible as failed, never retried in a loop. Returns how many were sent.
   */
  flush(deps: FlushDeps, where: { guildId?: string } = {}): Promise<number> {
    this.flushing ??= this.run(deps, where).finally(() => (this.flushing = null));
    return this.flushing;
  }

  private async run(deps: FlushDeps, where: { guildId?: string }): Promise<number> {
    const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let sent = 0;
    const queue = (await this.list(where)).filter((i) => i.state === "queued");
    for (let n = 0; n < queue.length; n++) {
      let item = queue[n];
      if (n > 0) await wait(FLUSH_SPACING_MS);
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await deps.send(item);
          await this.remove(item.clientId);
          await deps.onSent?.(item, res);
          sent++;
          break;
        } catch (e) {
          const status = statusOf(e);
          if (status === 409 && attempt === 0) {
            const fresh = await deps.reencrypt(item).catch(() => null);
            if (fresh) {
              await this.update(fresh);
              item = fresh;
              continue;
            }
            await this.markFailed(item.clientId, "key");
            break;
          }
          if (status === 0 || status === 401 || status === 429 || status >= 500) return sent;
          await this.markFailed(item.clientId, e instanceof Error ? e.message : "refused");
          break;
        }
      }
    }
    return sent;
  }
}

let shared: { userId: string; box: Outbox } | null = null;
export function outboxFor(userId: string): Outbox {
  if (shared?.userId !== userId) shared = { userId, box: new Outbox(idb(), userId) };
  return shared.box;
}
