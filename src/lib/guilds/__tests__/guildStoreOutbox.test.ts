import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const api = {
    list: vi.fn(),
    structure: vi.fn(),
    members: vi.fn(),
    messages: vi.fn(),
    send: vi.fn(),
    markRead: vi.fn(async () => ({})),
  };
  // "Encryption" for the test: the body is the text reversed behind a prefix naming the epoch (never the plaintext).
  const ring = {
    epoch: 1,
    load: vi.fn(async () => 1),
    hasCurrentKey: vi.fn(() => true),
    decrypt: vi.fn(async (_c: string, m: { body: string }) => [...m.body.replace(/^v\d:/, "")].reverse().join("")),
    encrypt: vi.fn(async (_c: string, text: string, _k?: string, reuse?: string) => ({
      body: `v${h2.epoch}:${[...text].reverse().join("")}`,
      epoch: h2.epoch,
      clientId: reuse ?? "client-" + Math.random().toString(36).slice(2),
    })),
    shareWithKeyless: vi.fn(async () => 0),
    refreshMembers: vi.fn(async () => []),
  };
  const h2 = ring;
  const sock = { handlers: null as null | { onEvent: (e: unknown) => void; onOpen?: () => void }, close: vi.fn() };
  return { api, ring, sock };
});

vi.mock("../guildApi", () => ({ guildApi: h.api, keyringApi: {} }));
vi.mock("../keyring", () => ({
  Keyring: function () {
    return h.ring;
  },
}));
vi.mock("../searchIndex", () => ({ unindexMessages: vi.fn(async () => {}) }));
vi.mock("../../identity", () => ({ loadIdentity: async () => ({ identity: {} }) }));
vi.mock("../socket", () => ({
  connectGuild: (_g: string, handlers: never) => {
    h.sock.handlers = handlers;
    return { sendTyping: vi.fn(), close: h.sock.close };
  },
}));
vi.mock("../../offline/db", async () => {
  const real = await vi.importActual<typeof import("../../offline/db")>("../../offline/db");
  const mem = new real.MemoryBackend();
  return { ...real, idb: () => mem, __mem: mem };
});

import { MemoryBackend } from "../../offline/db";
import * as dbMod from "../../offline/db";
import {
  deleteQueued,
  flushOutbox,
  guildSnapshot,
  initGuilds,
  openChannel,
  openGuild,
  resetGuilds,
  retryQueued,
  sendMessage,
} from "../guildStore";

const mem = (dbMod as unknown as { __mem: MemoryBackend }).__mem;
const chan = (id: string) => ({ id, name: id, type: "text", categoryId: null, position: 0, unread: 0, lastReadId: 0 });
const structure = { channels: [chan("a")], categories: [], roles: [], me: { perms: 0 } };
const server = (id: number, clientId: string, body: string) => ({
  id,
  channelId: "a",
  clientId,
  authorId: "u1",
  body,
  epoch: 1,
  createdAt: 1,
  editedAt: null,
  reactions: {},
  mentions: { users: [], roles: [], everyone: false },
});
const offlineErr = Object.assign(new Error("Can't reach the server."), { status: 0 });
const dump = () => JSON.stringify([...mem.data.outbox.values()]);
const msgs = () => guildSnapshot().messages["a"] ?? [];

beforeEach(async () => {
  vi.stubGlobal("indexedDB", {});
  Object.values(h.api).forEach((f) => f.mockReset());
  h.ring.epoch = 1;
  h.api.list.mockResolvedValue([]);
  h.api.structure.mockResolvedValue(structure);
  h.api.members.mockResolvedValue({ members: [], users: [] });
  h.api.messages.mockResolvedValue([]);
  h.api.markRead.mockResolvedValue({});
  mem.data.outbox.clear();
  await initGuilds("u1");
  await openGuild("g1");
  await openChannel("a");
});
afterEach(() => {
  resetGuilds();
  vi.unstubAllGlobals();
});

describe("offline outbox in the guild store", () => {
  it("a send with no connection is queued as ciphertext (never plaintext) and shown as not sent yet", async () => {
    h.api.send.mockRejectedValue(offlineErr);
    await sendMessage("a", "SECRET-PLAINTEXT");
    expect(dump()).not.toContain("SECRET-PLAINTEXT");
    expect(dump()).toContain("v1:"); // the ciphertext body
    expect(msgs()).toHaveLength(1);
    expect(msgs()[0]).toMatchObject({ pending: "queued", text: "SECRET-PLAINTEXT" });
    expect(mem.data.outbox.size).toBe(1);
  });

  it("back online it sends once with the same clientId, then shows the server's copy", async () => {
    h.api.send.mockRejectedValueOnce(offlineErr);
    await sendMessage("a", "hello");
    const clientId = msgs()[0].clientId;
    h.api.send.mockImplementation(async (_g: string, _c: string, b: { clientId: string; body: string }) =>
      server(7, b.clientId, b.body),
    );
    await flushOutbox();
    expect(h.api.send).toHaveBeenCalledTimes(2);
    expect(h.api.send.mock.calls[1][2]).toMatchObject({ clientId });
    expect(msgs()).toHaveLength(1);
    expect(msgs()[0]).toMatchObject({ id: 7, text: "hello" });
    expect(msgs()[0].pending).toBeUndefined();
    expect(mem.data.outbox.size).toBe(0);
  });

  it("the key rotated while offline: re-encrypts with the current epoch (old key opens it) and sends", async () => {
    h.api.send.mockRejectedValueOnce(offlineErr);
    await sendMessage("a", "late words");
    h.ring.epoch = 2; // rotation happened
    h.api.send.mockImplementation(
      async (_g: string, _c: string, b: { clientId: string; body: string; epoch: number }) => {
        if (b.epoch !== 2) throw Object.assign(new Error("The channel key changed."), { status: 409 });
        return server(8, b.clientId, b.body);
      },
    );
    await flushOutbox();
    expect(h.api.send).toHaveBeenCalledTimes(3);
    expect(h.api.send.mock.calls[2][2]).toMatchObject({ epoch: 2, body: `v2:${[..."late words"].reverse().join("")}` });
    expect(msgs()[0]).toMatchObject({ id: 8, text: "late words" });
  });

  it("a refusal marks it failed; Retry sends again; Delete removes it", async () => {
    h.api.send.mockRejectedValueOnce(offlineErr);
    await sendMessage("a", "x");
    const clientId = msgs()[0].clientId;
    h.api.send.mockRejectedValue(Object.assign(new Error("Slow mode"), { status: 403 }));
    await flushOutbox();
    expect(msgs()[0].pending).toBe("failed");
    const calls = h.api.send.mock.calls.length;
    await flushOutbox(); // no retry loop
    expect(h.api.send.mock.calls.length).toBe(calls);
    h.api.send.mockImplementation(async (_g: string, _c: string, b: { clientId: string; body: string }) =>
      server(9, b.clientId, b.body),
    );
    await retryQueued(clientId);
    expect(msgs()[0]).toMatchObject({ id: 9 });
    h.api.send.mockRejectedValueOnce(offlineErr);
    await sendMessage("a", "y");
    await deleteQueued(msgs().at(-1)!.clientId);
    expect(msgs()).toHaveLength(1);
    expect(mem.data.outbox.size).toBe(0);
  });

  it("the server's socket copy replaces the pending one (response lost)", async () => {
    h.api.send.mockRejectedValueOnce(offlineErr);
    await sendMessage("a", "echo");
    const q = msgs()[0];
    h.sock.handlers!.onEvent({ type: "message", message: server(11, q.clientId, q.body) });
    await new Promise((r) => setTimeout(r, 5));
    expect(msgs()).toHaveLength(1);
    expect(msgs()[0]).toMatchObject({ id: 11 });
    expect(mem.data.outbox.size).toBe(0);
  });

  it("opening a channel offline reads saved ciphertext and shows queued items", async () => {
    h.api.send.mockRejectedValueOnce(offlineErr);
    await sendMessage("a", "queued one");
    h.api.messages.mockRejectedValue(offlineErr);
    await openChannel("a");
    expect(msgs().some((m) => m.pending === "queued" && m.text === "queued one")).toBe(true);
  });
});
