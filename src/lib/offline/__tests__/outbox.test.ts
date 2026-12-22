import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryBackend } from "../db";
import { Outbox, OUTBOX_MAX, OUTBOX_MAX_AGE_MS, OutboxError, type FlushDeps, type QueuedMessage } from "../outbox";

const item = (n: number, over: Partial<QueuedMessage> = {}) => ({
  clientId: "cid" + n,
  guildId: "g1",
  channelId: "c1",
  body: "v1.cipher" + n,
  epoch: 1,
  replyTo: null,
  ...over,
});
class Err extends Error {
  constructor(
    readonly status: number,
    m = "x",
  ) {
    super(m);
  }
}
let backend: MemoryBackend;
let box: Outbox;
let t = 1_000_000;
beforeEach(() => {
  backend = new MemoryBackend();
  t = 1_000_000;
  box = new Outbox(backend, "u1", () => t++);
});
const deps = (over: Partial<FlushDeps> = {}): FlushDeps & { sent: string[] } => {
  const sent: string[] = [];
  return {
    sent,
    send: async (i) => void sent.push(i.clientId),
    reencrypt: async () => null,
    wait: async () => {},
    ...over,
  };
};

describe("outbox", () => {
  it("stores ciphertext only, with its clientId, and flushes in order then empties", async () => {
    await box.add(item(1));
    await box.add(item(2));
    await box.add(item(3));
    const d = deps();
    expect(await box.flush(d)).toBe(3);
    expect(d.sent).toEqual(["cid1", "cid2", "cid3"]);
    expect(await box.list()).toEqual([]);
  });

  it("never holds plaintext: only the body field carries text and it is what the caller gave (ciphertext)", async () => {
    await box.add(item(1));
    const raw = JSON.stringify([...backend.data.outbox.values()]);
    expect(raw).toContain("v1.cipher1");
    expect(raw).not.toMatch(/"text"/);
  });

  it("spaces sends by 250 ms", async () => {
    await box.add(item(1));
    await box.add(item(2));
    await box.add(item(3));
    const wait = vi.fn(async () => {});
    await box.flush(deps({ wait }));
    expect(wait).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(250);
  });

  it("caps at 50 items, 32 kB each, and drops items older than 7 days", async () => {
    for (let i = 0; i < OUTBOX_MAX; i++) await box.add(item(i));
    await expect(box.add(item(99))).rejects.toMatchObject({ reason: "full" });
    await expect(
      new Outbox(new MemoryBackend(), "u1").add(item(1, { body: "x".repeat(33_000) })),
    ).rejects.toBeInstanceOf(OutboxError);
    t += OUTBOX_MAX_AGE_MS + 1;
    expect(await box.list()).toEqual([]);
  });

  it("only sees the signed-in person's items", async () => {
    await box.add(item(1));
    expect(await new Outbox(backend, "u2").list()).toEqual([]);
  });

  it("stops quietly with no connection, keeps the queue, and sends it later (duplicate send is the server's dedupe)", async () => {
    await box.add(item(1));
    await box.add(item(2));
    expect(await box.flush(deps({ send: async () => Promise.reject(new Err(0)) }))).toBe(0);
    expect(await box.list()).toHaveLength(2);
    const d = deps();
    expect(await box.flush(d)).toBe(2);
    expect(d.sent).toEqual(["cid1", "cid2"]);
  });

  it("stops on 401, 429 and 5xx without marking items failed", async () => {
    for (const status of [401, 429, 503]) {
      const b = new Outbox(new MemoryBackend(), "u1");
      await b.add(item(1));
      await b.add(item(2));
      const send = vi.fn(async () => Promise.reject(new Err(status)));
      await b.flush(deps({ send }));
      expect(send).toHaveBeenCalledTimes(1);
      expect((await b.list()).every((i) => i.state === "queued")).toBe(true);
    }
  });

  it("marks a 4xx refusal failed (no retry loop), keeps going, and Retry puts it back", async () => {
    await box.add(item(1));
    await box.add(item(2));
    const send = vi.fn(async (i: QueuedMessage) => {
      if (i.clientId === "cid1") throw new Err(403, "Slow mode");
    });
    expect(await box.flush(deps({ send }))).toBe(1);
    expect(send).toHaveBeenCalledTimes(2);
    const left = await box.list();
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ clientId: "cid1", state: "failed", error: "Slow mode" });
    // a failed item is not retried by the next flush
    await box.flush(deps({ send }));
    expect(send).toHaveBeenCalledTimes(2);
    await box.retry("cid1");
    expect((await box.list())[0].state).toBe("queued");
  });

  it("epoch rotated while offline: re-encrypts with the current key and sends once", async () => {
    await box.add(item(1, { epoch: 1 }));
    const send = vi.fn(async (i: QueuedMessage) => {
      if (i.epoch === 1) throw new Err(409);
    });
    const reencrypt = vi.fn(async (i: QueuedMessage) => ({ ...i, epoch: 2, body: "v1.newkey" }));
    expect(await box.flush(deps({ send, reencrypt }))).toBe(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toMatchObject({ epoch: 2, body: "v1.newkey", clientId: "cid1" });
    expect(await box.list()).toEqual([]);
  });

  it("epoch refused and no way to re-encrypt: failed, not looped", async () => {
    await box.add(item(1));
    const send = vi.fn(async () => Promise.reject(new Err(409)));
    await box.flush(deps({ send }));
    expect(send).toHaveBeenCalledTimes(1);
    expect((await box.list())[0].state).toBe("failed");
  });

  it("two overlapping flushes share one run", async () => {
    await box.add(item(1));
    const send = vi.fn(async () => {});
    const [a, b] = await Promise.all([box.flush(deps({ send })), box.flush(deps({ send }))]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });
});

describe("outbox storage failure", () => {
  it("maps a quota error to an OutboxError so the composer keeps the typed text", async () => {
    const failing = new MemoryBackend();
    failing.put = async () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    const b = new Outbox(failing, "u1");
    await expect(b.add(item(1))).rejects.toMatchObject({ reason: "storage" });
  });
});
