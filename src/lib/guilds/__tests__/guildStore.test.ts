import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const api = {
    list: vi.fn(),
    structure: vi.fn(),
    members: vi.fn(),
    messages: vi.fn(),
    markRead: vi.fn(async () => ({})),
    listPins: vi.fn(),
    pin: vi.fn(async () => ({})),
    unpin: vi.fn(async () => ({})),
    kick: vi.fn(async () => ({ rotationNeeded: true })),
    ban: vi.fn(async () => ({ rotationNeeded: true, purged: 2, morePurge: false })),
    reports: vi.fn(async () => ({ reports: [], open: 3, next: null })),
    remove: vi.fn(async () => ({})),
    bulkDelete: vi.fn(async () => ({ deleted: 2 })),
  };
  const ring = {
    load: vi.fn(async () => 1),
    hasCurrentKey: vi.fn(() => true),
    decrypt: vi.fn(async (_c: string, m: { body: string }) => m.body),
    shareWithKeyless: vi.fn(async () => 0),
    refreshMembers: vi.fn(async () => []),
    rotate: vi.fn(async () => 2),
    decryptSnapshot: vi.fn(async () => "snap"),
  };
  const unindex = vi.fn(async () => {});
  const sock = { handlers: null as null | { onEvent: (e: unknown) => void; onOpen?: () => void }, close: vi.fn() };
  return { api, ring, sock, unindex };
});

vi.mock("../guildApi", () => ({ guildApi: h.api, keyringApi: {} }));
vi.mock("../keyring", () => ({
  Keyring: function () {
    return h.ring;
  },
}));
vi.mock("../searchIndex", () => ({ unindexMessages: h.unindex }));
vi.mock("../../identity", () => ({ loadIdentity: async () => ({ identity: {} }) }));
vi.mock("../socket", () => ({
  connectGuild: (_g: string, handlers: never) => {
    h.sock.handlers = handlers;
    return { sendTyping: vi.fn(), close: h.sock.close };
  },
}));

import {
  banMember,
  bulkDeleteMessages,
  deleteMessage,
  dismissRemoval,
  guildSnapshot,
  initGuilds,
  kickMember,
  loadPins,
  openChannel,
  openGuild,
  openReportText,
  resetGuilds,
  togglePin,
} from "../guildStore";

const chan = (id: string) => ({ id, name: id, type: "text", categoryId: null, position: 0, unread: 0, lastReadId: 0 });
const structure = { channels: [chan("a"), chan("b")], categories: [], roles: [], me: {} as Record<string, unknown> };
const m = (id: number, channelId: string) => ({
  id,
  channelId,
  clientId: `c${id}`,
  authorId: "u2",
  body: `t${id}`,
  epoch: 1,
  createdAt: 1,
  editedAt: null,
  reactions: [],
});

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(async () => {
  vi.useFakeTimers();
  Object.values(h.api).forEach((f) => f.mockReset());
  h.api.list.mockResolvedValue([]);
  h.api.structure.mockResolvedValue(structure);
  h.api.members.mockResolvedValue({ members: [], users: [] });
  h.api.messages.mockResolvedValue([m(1, "a"), m(2, "a")]);
  h.api.markRead.mockResolvedValue({});
  h.ring.shareWithKeyless.mockClear();
  h.ring.rotate.mockClear();
  h.unindex.mockClear();
  await initGuilds("u1");
});
afterEach(() => {
  resetGuilds();
  vi.useRealTimers();
});

describe("guildStore network behaviour", () => {
  it("throttles read receipts to one request per window and sends the newest id last", async () => {
    await openGuild("g1");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.api.markRead).toHaveBeenCalledTimes(1);
    for (let id = 3; id < 13; id++) {
      h.sock.handlers!.onEvent({ type: "message", message: m(id, "a") });
      await flush();
    }
    expect(h.api.markRead).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3100);
    expect(h.api.markRead).toHaveBeenCalledTimes(2);
    expect(h.api.markRead).toHaveBeenLastCalledWith("g1", "a", 12);
  });

  it("keeps messages in id order when their decryptions finish out of order", async () => {
    await openGuild("g1");
    await vi.advanceTimersByTimeAsync(0);
    const slow: { release: () => void } = { release: () => {} };
    h.ring.decrypt.mockImplementation(async (_c: string, x: { id?: number; body: string }) => {
      if (x.id === 5) await new Promise<void>((r) => (slow.release = r)); // message 5 decrypts last
      return x.body;
    });
    h.sock.handlers!.onEvent({ type: "message", message: m(5, "a") });
    h.sock.handlers!.onEvent({ type: "message", message: m(6, "a") });
    await flush();
    slow.release();
    await flush();
    expect(guildSnapshot().messages.a!.map((x) => x.id)).toEqual([1, 2, 5, 6]);
  });

  it("shares keys once per minute per channel, not on every open", async () => {
    await openGuild("g1");
    await openChannel("a");
    await openChannel("a");
    expect(h.ring.shareWithKeyless).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61_000);
    await openChannel("a");
    expect(h.ring.shareWithKeyless).toHaveBeenCalledTimes(2);
  });

  it("coalesces a burst of structure and member events into one refetch each", async () => {
    await openGuild("g1");
    h.api.structure.mockClear();
    h.api.members.mockClear();
    for (let i = 0; i < 20; i++) {
      h.sock.handlers!.onEvent({ type: "structure" });
      h.sock.handlers!.onEvent({ type: "member-join", userId: "x" });
    }
    await vi.advanceTimersByTimeAsync(400);
    expect(h.api.structure).toHaveBeenCalledTimes(1);
    expect(h.api.members).toHaveBeenCalledTimes(1);
  });

  it("does not resync on the first socket open, but does after a reconnect", async () => {
    await openGuild("g1");
    h.api.structure.mockClear();
    h.api.messages.mockClear();
    h.sock.handlers!.onOpen!();
    await vi.advanceTimersByTimeAsync(500);
    expect(h.api.structure).not.toHaveBeenCalled();
    h.sock.handlers!.onOpen!();
    await vi.advanceTimersByTimeAsync(500);
    expect(h.api.structure).toHaveBeenCalledTimes(1);
    expect(h.api.messages).toHaveBeenCalled();
  });

  it("closes the socket on reset and ignores a slow guild load after a switch", async () => {
    let release!: (v: unknown) => void;
    h.api.structure.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const first = openGuild("g1");
    await flush();
    await openGuild("g2");
    release(structure);
    await first;
    expect(h.api.messages).toHaveBeenCalledWith("g2", "a");
    expect(h.api.messages).not.toHaveBeenCalledWith("g1", "a");
    resetGuilds();
    expect(h.sock.close).toHaveBeenCalled();
  });

  it("fetches pins lazily: not on channel open, once when asked, and togglePin knows the current state", async () => {
    h.api.listPins.mockResolvedValue([m(1, "a")]);
    await openGuild("g1");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.api.listPins).not.toHaveBeenCalled();
    await loadPins("a");
    await loadPins("a");
    expect(h.api.listPins).toHaveBeenCalledTimes(1);
    await togglePin("a", 1);
    expect(h.api.unpin).toHaveBeenCalledWith("g1", "a", 1);
    await togglePin("a", 1);
    expect(h.api.pin).toHaveBeenCalledWith("g1", "a", 1);
  });

  it("merges nicknames into users on load and follows member-nick events (set, change, clear)", async () => {
    h.api.members.mockResolvedValue({
      members: [
        { userId: "u1", joinedAt: 1, roleIds: [], nickname: null },
        { userId: "u2", joinedAt: 2, roleIds: [], nickname: "Annie" },
      ],
      users: [
        { id: "u1", username: "me", displayName: "Me", x25519: null, ed25519: null },
        { id: "u2", username: "ana", displayName: "Ana", x25519: null, ed25519: null },
      ],
    });
    await openGuild("g1");
    await vi.advanceTimersByTimeAsync(0);
    expect(guildSnapshot().users.u2.nickname).toBe("Annie");
    expect(guildSnapshot().users.u1.nickname).toBeNull();
    h.sock.handlers!.onEvent({ type: "member-nick", userId: "u1", nickname: "Boss" });
    await flush();
    expect(guildSnapshot().users.u1.nickname).toBe("Boss");
    expect(guildSnapshot().members.find((x) => x.userId === "u1")?.nickname).toBe("Boss");
    h.sock.handlers!.onEvent({ type: "member-nick", userId: "u2", nickname: null });
    await flush();
    expect(guildSnapshot().users.u2.nickname).toBeNull();
    h.sock.handlers!.onEvent({ type: "member-nick", userId: "ghost", nickname: "x" });
    await flush();
    expect(guildSnapshot().users.ghost).toBeUndefined();
  });

  describe("moderation frames and actions", () => {
    it("delete and bulk-delete frames drop messages and purge them from the local search index", async () => {
      await openGuild("g1");
      await vi.advanceTimersByTimeAsync(0);
      h.sock.handlers!.onEvent({ type: "message", message: m(3, "a") });
      await flush();
      h.sock.handlers!.onEvent({ type: "delete", channelId: "a", id: 1 });
      await flush();
      expect(h.unindex).toHaveBeenCalledWith("g1", "a", [1]);
      expect(guildSnapshot().messages.a.map((x) => x.id)).toEqual([2, 3]);
      h.sock.handlers!.onEvent({ type: "bulk-delete", channelId: "a", ids: [2, 3] });
      await flush();
      expect(h.unindex).toHaveBeenCalledWith("g1", "a", [2, 3]);
      expect(guildSnapshot().messages.a).toEqual([]);
    });

    it("keeps a notice when a moderator removes my message, and lets me dismiss it", async () => {
      await openGuild("g1");
      h.sock.handlers!.onEvent({ type: "message-removed", channelId: "a", id: 7, reason: "spam" });
      await flush();
      const [r] = guildSnapshot().removals;
      expect(r).toMatchObject({ channelId: "a", id: 7, reason: "spam" });
      dismissRemoval(r);
      expect(guildSnapshot().removals).toEqual([]);
    });

    it("follows the open-report count, and fetches it once at open for people who can manage messages", async () => {
      structure.me = { perms: 1 << 6 };
      try {
        await openGuild("g1");
        await vi.advanceTimersByTimeAsync(0);
        expect(h.api.reports).toHaveBeenCalledWith("g1", "open", null, 1);
        expect(guildSnapshot().reportsOpen).toBe(3);
        h.sock.handlers!.onEvent({ type: "reports-open", count: 5 });
        await flush();
        expect(guildSnapshot().reportsOpen).toBe(5);
      } finally {
        structure.me = {};
      }
    });

    it("member-timeout updates the member, and my own timeout also refreshes my permissions", async () => {
      h.api.members.mockResolvedValue({
        members: [
          { userId: "u1", joinedAt: 1, roleIds: [] },
          { userId: "u2", joinedAt: 1, roleIds: [] },
        ],
        users: [],
      });
      await openGuild("g1");
      await vi.advanceTimersByTimeAsync(0);
      const until = Date.now() + 60_000;
      h.api.structure.mockClear();
      h.sock.handlers!.onEvent({ type: "member-timeout", userId: "u2", until });
      await flush();
      expect(guildSnapshot().members.find((x) => x.userId === "u2")?.timeoutUntil).toBe(until);
      await vi.advanceTimersByTimeAsync(400);
      expect(h.api.structure).not.toHaveBeenCalled();
      h.sock.handlers!.onEvent({ type: "member-timeout", userId: "u1", until });
      await flush();
      expect(guildSnapshot().structure?.me.timeoutUntil).toBe(until);
      await vi.advanceTimersByTimeAsync(400);
      expect(h.api.structure).toHaveBeenCalledTimes(1);
      h.sock.handlers!.onEvent({ type: "member-timeout", userId: "u2", until: null });
      await flush();
      expect(guildSnapshot().members.find((x) => x.userId === "u2")?.timeoutUntil).toBeNull();
    });

    it("seal-wanted makes a key holder seal again at once (not rate limited), and ignores other channels", async () => {
      await openGuild("g1");
      await openChannel("a");
      h.ring.shareWithKeyless.mockClear();
      h.sock.handlers!.onEvent({ type: "seal-wanted", channelId: "b", userId: "u9", epoch: 1 });
      await flush();
      expect(h.ring.shareWithKeyless).not.toHaveBeenCalled();
      h.sock.handlers!.onEvent({ type: "seal-wanted", channelId: "a", userId: "u9", epoch: 1 });
      await flush();
      expect(h.ring.shareWithKeyless).toHaveBeenCalledTimes(1);
    });

    it("kick sends the reason and rotates only the channels the server flagged rotatePending", async () => {
      await openGuild("g1");
      await vi.advanceTimersByTimeAsync(0);
      h.api.structure.mockResolvedValue({
        ...structure,
        channels: [
          chan("a"),
          { ...chan("b"), rotatePending: true },
          { ...chan("v"), type: "voice", rotatePending: true },
        ],
      });
      await kickMember("u9", "spam");
      expect(h.api.kick).toHaveBeenCalledWith("g1", "u9", "spam");
      expect(h.ring.rotate).toHaveBeenCalledTimes(1);
      expect(h.ring.rotate).toHaveBeenCalledWith("b");
    });

    it("ban sends reason and purge hours and returns the purge result", async () => {
      await openGuild("g1");
      h.api.structure.mockResolvedValue({ ...structure, channels: [{ ...chan("a"), rotatePending: true }] });
      const res = await banMember("u9", { reason: "raid", purgeHours: 24 });
      expect(h.api.ban).toHaveBeenCalledWith("g1", { userId: "u9", reason: "raid", purgeHours: 24 });
      expect(res.purged).toBe(2);
      expect(h.ring.rotate).toHaveBeenCalledWith("a");
    });

    it("a moderator delete sends the reason; bulk delete sends all ids once; both leave the search index", async () => {
      await openGuild("g1");
      await vi.advanceTimersByTimeAsync(0);
      await deleteMessage("a", 1, "off topic");
      expect(h.api.remove).toHaveBeenCalledWith("g1", "a", 1, "off topic");
      expect(await bulkDeleteMessages("a", [2], "cleanup")).toBe(2);
      expect(h.api.bulkDelete).toHaveBeenCalledWith("g1", "a", [2], "cleanup");
      expect(h.unindex).toHaveBeenCalledTimes(2);
      expect(guildSnapshot().messages.a).toEqual([]);
    });

    it("opens a report snapshot with the keyring and the reported author", async () => {
      await openGuild("g1");
      const text = await openReportText({
        id: 1,
        channelId: "a",
        messageId: 9,
        reporter: "u3",
        author: "u2",
        reason: "spam",
        note: "",
        snapshot: { body: "e2e1.x.y", epoch: 1, clientId: "c", createdAt: 1 },
        status: "open",
        handledBy: null,
        at: 1,
      });
      expect(text).toBe("snap");
      expect(h.ring.decryptSnapshot).toHaveBeenCalledWith("a", expect.objectContaining({ authorId: "u2", epoch: 1 }));
    });
  });
});
