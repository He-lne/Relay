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
  };
  const ring = {
    load: vi.fn(async () => 1),
    hasCurrentKey: vi.fn(() => true),
    decrypt: vi.fn(async (_c: string, m: { body: string }) => m.body),
    shareWithKeyless: vi.fn(async () => 0),
    refreshMembers: vi.fn(async () => []),
  };
  const sock = { handlers: null as null | { onEvent: (e: unknown) => void; onOpen?: () => void }, close: vi.fn() };
  return { api, ring, sock };
});

vi.mock("../guildApi", () => ({ guildApi: h.api, keyringApi: {} }));
vi.mock("../keyring", () => ({
  Keyring: function () {
    return h.ring;
  },
}));
vi.mock("../../identity", () => ({ loadIdentity: async () => ({ identity: {} }) }));
vi.mock("../socket", () => ({
  connectGuild: (_g: string, handlers: never) => {
    h.sock.handlers = handlers;
    return { sendTyping: vi.fn(), close: h.sock.close };
  },
}));

import { guildSnapshot, initGuilds, loadPins, openChannel, openGuild, resetGuilds, togglePin } from "../guildStore";

const chan = (id: string) => ({ id, name: id, type: "text", categoryId: null, position: 0, unread: 0, lastReadId: 0 });
const structure = { channels: [chan("a"), chan("b")], categories: [], roles: [], me: {} };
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
});
