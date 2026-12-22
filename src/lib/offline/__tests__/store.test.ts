import { beforeEach, describe, expect, it } from "vitest";
import type { GuildMessage } from "../../../../shared/types/guilds";
import { MemoryBackend } from "../db";
import { deriveSealKey } from "../seal";
import { MAX_AGE_MS, MAX_CHANNELS, MAX_PER_CHANNEL, OfflineStore, type StoreEnv } from "../store";

const CANARY = "PLAINTEXT-CANARY-do-not-store";
const msg = (id: number, channelId = "c1", extra: Record<string, unknown> = {}): GuildMessage =>
  ({
    id,
    channelId,
    authorId: "u2",
    body: "v1.ciphertext" + id,
    replyTo: null,
    createdAt: 1000 + id,
    editedAt: null,
    reactions: { "👍": ["u3"] },
    epoch: 1,
    clientId: "cid" + id,
    mentions: {},
    ...extra,
  }) as GuildMessage;

let backend: MemoryBackend;
let env: StoreEnv & { on: boolean; pass: boolean; k: CryptoKey | null; t: number };
let store: OfflineStore;
beforeEach(() => {
  backend = new MemoryBackend();
  env = {
    userId: "u1",
    on: true,
    pass: false,
    k: null,
    t: 1,
    enabled: () => env.on,
    passcodeSet: () => env.pass,
    key: () => env.k,
    now: () => env.t++,
  };
  store = new OfflineStore(backend, env);
});

const everything = () => JSON.stringify([...Object.values(backend.data).flatMap((m) => [...m.values()])]);

describe("offline message cache", () => {
  it("stores only ciphertext fields: a plaintext canary on the in-memory message never reaches the database", async () => {
    await store.putMessages("c1", [msg(1, "c1", { text: CANARY, preview: CANARY }), msg(2)]);
    expect(everything()).not.toContain(CANARY);
    expect(everything()).not.toContain("reactions");
    const got = await store.getMessages("c1");
    expect(got.map((m) => m.id)).toEqual([1, 2]);
    expect(got[0].body).toBe("v1.ciphertext1");
    expect(got[0]).not.toHaveProperty("text");
  });

  it("never stores webhook or bot posts (they are plaintext by design)", async () => {
    await store.putMessages("c1", [msg(1, "c1", { epoch: 0, plain: true, body: CANARY }), msg(2)]);
    expect(everything()).not.toContain(CANARY);
    expect((await store.getMessages("c1")).map((m) => m.id)).toEqual([2]);
  });

  it(`keeps the newest ${MAX_PER_CHANNEL} messages per channel`, async () => {
    const many = Array.from({ length: MAX_PER_CHANNEL + 30 }, (_, i) => msg(i + 1));
    await store.putMessages("c1", many);
    const got = await store.getMessages("c1");
    expect(got).toHaveLength(MAX_PER_CHANNEL);
    expect(got[0].id).toBe(31);
  });

  it(`keeps the ${MAX_CHANNELS} most recent channels`, async () => {
    for (let i = 0; i < MAX_CHANNELS + 3; i++) await store.putMessages("ch" + i, [msg(1, "ch" + i)]);
    expect(await store.getMessages("ch0")).toHaveLength(0);
    expect(await store.getMessages("ch2")).toHaveLength(0);
    expect(await store.getMessages("ch3")).toHaveLength(1);
    expect(await store.getMessages("ch" + (MAX_CHANNELS + 2))).toHaveLength(1);
  });

  it("is per user and does nothing when switched off", async () => {
    await store.putMessages("c1", [msg(1)]);
    const other = new OfflineStore(backend, { ...env, userId: "u9" });
    expect(await other.getMessages("c1")).toEqual([]);
    env.on = false;
    await store.putMessages("c1", [msg(2)]);
    expect(await store.getMessages("c1")).toEqual([]);
    env.on = true;
    expect((await store.getMessages("c1")).map((m) => m.id)).toEqual([1]);
  });

  it("removes deleted messages and clears whole channels", async () => {
    await store.putMessages("c1", [msg(1), msg(2), msg(3)]);
    await store.remove("c1", [2]);
    expect((await store.getMessages("c1")).map((m) => m.id)).toEqual([1, 3]);
    await store.clearChannels(["c1"]);
    expect(await store.getMessages("c1")).toEqual([]);
  });

  it("with a passcode the rows are sealed, unreadable once locked, and writes pause while locked", async () => {
    env.pass = true;
    env.k = await deriveSealKey("1234", new Uint8Array(16));
    await store.putMessages("c1", [msg(1, "c1", { body: "v1.secretbody" })]);
    expect(everything()).not.toContain("v1.secretbody");
    expect((await store.getMessages("c1"))[0].body).toBe("v1.secretbody");

    env.k = null; // the app locked
    expect(await store.getMessages("c1")).toEqual([]);
    await store.putMessages("c1", [msg(2)]);
    env.k = await deriveSealKey("1234", new Uint8Array(16));
    expect((await store.getMessages("c1")).map((m) => m.id)).toEqual([1]);

    env.k = await deriveSealKey("9999", new Uint8Array(16)); // wrong PIN
    expect(await store.getMessages("c1")).toEqual([]);
  });

  it("reports row count and size", async () => {
    await store.putMessages("c1", [msg(1), msg(2)]);
    const s = await store.stats();
    expect(s.rows).toBe(2);
    expect(s.bytes).toBeGreaterThan(50);
  });
});

describe("offline cache hygiene", () => {
  it("after an online fetch, rows the server no longer returns inside the page are removed", async () => {
    await store.putMessages("c1", [msg(1), msg(2), msg(3), msg(4)]);
    await store.reconcile("c1", [msg(2), msg(4)]); // 3 was deleted while offline; 1 is older than the page
    expect((await store.getMessages("c1")).map((m) => m.id)).toEqual([1, 2, 4]);
    await store.reconcile("c1", []); // an empty channel
    expect(await store.getMessages("c1")).toEqual([]);
  });

  it("drops rows not refreshed within the maximum age", async () => {
    await store.putMessages("c1", [msg(1)]);
    env.t += MAX_AGE_MS + 5;
    expect(await store.getMessages("c1")).toEqual([]);
    expect(everything()).not.toContain("cid1");
  });

  it("forgets the channels of servers that are no longer mine, including ones saved without a server", async () => {
    await store.putMessages("c1", [msg(1, "c1")], "gA");
    await store.putMessages("c2", [msg(1, "c2")], "gB");
    await store.putMessages("c3", [msg(1, "c3")]); // saved before servers were recorded
    await store.retainGuilds(["gA"]);
    expect(await store.getMessages("c1")).toHaveLength(1);
    expect(await store.getMessages("c2")).toEqual([]);
    expect(await store.getMessages("c3")).toEqual([]);
  });

  it("binds each sealed row to its slot: a sealed row moved to another key does not open", async () => {
    env.pass = true;
    env.k = await deriveSealKey("1234", new Uint8Array(16));
    await store.putMessages("c1", [msg(1, "c1", { body: "v1.one" }), msg(2, "c1", { body: "v1.two" })]);
    const rows = [...backend.data.msgs.values()] as { k: string; sealed: unknown }[];
    const [a, b] = rows;
    (b as { sealed: unknown }).sealed = (a as { sealed: unknown }).sealed; // swap row 1's ciphertext into row 2's slot
    backend.data.msgs.set(b.k, b);
    expect((await store.getMessages("c1")).map((m) => m.body)).toEqual(["v1.one"]);
  });

  it("returns nothing while locked even if unsealed rows from before the passcode are still there", async () => {
    await store.putMessages("c1", [msg(1)]);
    env.pass = true;
    env.k = null;
    expect(await store.getMessages("c1")).toEqual([]);
  });
});
