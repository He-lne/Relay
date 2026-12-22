import { describe, expect, it } from "vitest";
import { encryptMessage } from "../../shared/crypto/channelKeys";
import { api } from "./helpers";
import { addToGuild, keyOf, makeGuild, registerMember, say, type Member, type TestGuild } from "./guild-helpers";

async function post(m: Member, g: TestGuild, clientId: string, text = "hello") {
  const epoch = 1;
  const body = await encryptMessage(keyOf(g, g.channelId, epoch), text, {
    guildId: g.guildId,
    channelId: g.channelId,
    epoch,
    authorId: m.userId,
    kind: "text",
    clientId,
  });
  return api(m, "POST", `/api/guilds/${g.guildId}/channels/${g.channelId}/messages`, { body, epoch, clientId });
}

describe("outbox: send dedupe by clientId (B0)", () => {
  it("the same clientId twice gives one row and the same message", async () => {
    const owner = await registerMember("dd" + crypto.randomUUID().slice(0, 8));
    const g = await makeGuild(owner);
    const clientId = crypto.randomUUID();
    const a = await post(owner, g, clientId);
    const b = await post(owner, g, clientId);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body.message.id).toBe(a.body.message.id);
    expect(b.body.message.body).toBe(a.body.message.body);
    const list = await api(owner, "GET", `/api/guilds/${g.guildId}/channels/${g.channelId}/messages`);
    expect(list.body.messages).toHaveLength(1);
  });

  it("parallel duplicates still make one row", async () => {
    const owner = await registerMember("dp" + crypto.randomUUID().slice(0, 8));
    const g = await makeGuild(owner);
    const clientId = crypto.randomUUID();
    const res = await Promise.all([post(owner, g, clientId), post(owner, g, clientId), post(owner, g, clientId)]);
    expect(new Set(res.map((r) => r.body.message.id)).size).toBe(1);
    const list = await api(owner, "GET", `/api/guilds/${g.guildId}/channels/${g.channelId}/messages`);
    expect(list.body.messages).toHaveLength(1);
  });

  it("another person with the same clientId is a new message", async () => {
    const owner = await registerMember("do" + crypto.randomUUID().slice(0, 8));
    const other = await registerMember("dq" + crypto.randomUUID().slice(0, 8));
    const g = await makeGuild(owner);
    await addToGuild(owner, other, g);
    const clientId = crypto.randomUUID();
    const a = await post(owner, g, clientId);
    const b = await post(other, g, clientId);
    expect(b.body.message.id).not.toBe(a.body.message.id);
  });
});

describe("history cursor (B0, R10)", () => {
  it("after returns only newer messages, oldest first, and pages", async () => {
    const owner = await registerMember("dc" + crypto.randomUUID().slice(0, 8));
    const g = await makeGuild(owner);
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) ids.push((await say(owner, g, "m" + i)).body.message.id);
    const url = `/api/guilds/${g.guildId}/channels/${g.channelId}/messages`;
    const r = await api(owner, "GET", `${url}?after=${ids[1]}`);
    expect(r.body.messages.map((m: { id: number }) => m.id)).toEqual(ids.slice(2));
    const page = await api(owner, "GET", `${url}?after=${ids[0]}&limit=2`);
    expect(page.body.messages.map((m: { id: number }) => m.id)).toEqual(ids.slice(1, 3));
    const none = await api(owner, "GET", `${url}?after=${ids[4]}`);
    expect(none.body.messages).toEqual([]);
    expect((await api(owner, "GET", `${url}?after=abc`)).status).toBe(400);
  });
});
