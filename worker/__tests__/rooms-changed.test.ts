import { beforeEach, describe, expect, it } from "vitest";
import { acceptedDm, api, connectLobby, db, openDm, register } from "./helpers";

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM messages"),
    db.prepare("DELETE FROM rooms"),
    db.prepare("DELETE FROM users"),
  ]);
});

type Lobby = Awaited<ReturnType<typeof connectLobby>>;

/** Runs `act`, then checks each listed Lobby socket received a rooms-changed event for it. */
async function expectChanged(sockets: Lobby[], act: () => Promise<unknown>) {
  const before = sockets.map((s) => s.count());
  await act();
  for (const [i, s] of sockets.entries()) expect(await s.changedSince(before[i])).toBe(true);
}

/** The client no longer polls, so every change to someone's chat list must reach them as a Lobby event. */
describe("Lobby rooms-changed", () => {
  it("fires for both people on a new request, accept, and decline", async () => {
    const [a, b, c] = [await register("alice"), await register("bobby"), await register("carol")];
    const [la, lb, lc] = [await connectLobby(a), await connectLobby(b), await connectLobby(c)];

    let roomId = "";
    await expectChanged([lb], async () => (roomId = await openDm(a, b)));
    // Both sides: the accepter's other devices need to drop the "request" state too.
    await expectChanged([la, lb], () => api(b, "POST", `/api/rooms/${roomId}/accept`));

    const pending = await openDm(a, c);
    await expectChanged([la, lc], () => api(c, "POST", `/api/rooms/${pending}/decline`));
  });

  it("fires for everyone on group create, add, remove and delete", async () => {
    const [a, b, c] = [await register("alice"), await register("bobby"), await register("carol")];
    await acceptedDm(a, b);
    await acceptedDm(a, c);
    const [la, lb, lc] = [await connectLobby(a), await connectLobby(b), await connectLobby(c)];

    let gid = "";
    await expectChanged([la, lb], async () => {
      const res = await api(a, "POST", "/api/groups", { name: "Crew", memberIds: [b.userId] });
      expect(res.status).toBe(201);
      gid = res.body.room.id;
    });
    await expectChanged([lb, lc], async () => {
      expect((await api(a, "POST", `/api/rooms/${gid}/members`, { userIds: [c.userId] })).status).toBe(200);
    });
    await expectChanged([lb, lc], async () => {
      expect((await api(a, "DELETE", `/api/rooms/${gid}/members/${c.userId}`)).status).toBe(200);
    });
    await expectChanged([la, lb], async () => {
      expect((await api(a, "DELETE", `/api/rooms/${gid}`)).status).toBe(200);
    });
  });

  it("fires when an invite link is used", async () => {
    const [a, b, c] = [await register("alice"), await register("bobby"), await register("carol")];
    await acceptedDm(a, b);
    const gid = (await api(a, "POST", "/api/groups", { name: "Crew", memberIds: [b.userId] })).body.room.id;
    const code = (await api(a, "POST", `/api/rooms/${gid}/invite`)).body.room.inviteCode;
    expect(code).toBeTruthy();
    const [la, lc] = [await connectLobby(a), await connectLobby(c)];
    await expectChanged([la, lc], async () => {
      expect((await api(c, "POST", `/api/invite/${code}`)).status).toBe(200);
    });
  });
});
