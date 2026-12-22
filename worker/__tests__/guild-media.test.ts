import { env, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { api, db, type Client } from "./helpers";
import { addToGuild, makeGuild, registerMember } from "./guild-helpers";

const bucket = (env as unknown as { MEDIA: R2Bucket }).MEDIA;
const ORIGIN = "https://relay.test";

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM guild_members"),
    db.prepare("DELETE FROM guilds"),
    db.prepare("DELETE FROM users"),
  ]);
});

async function setup() {
  const [owner, friend, stranger] = [
    await registerMember("owner"),
    await registerMember("friend"),
    await registerMember("stranger"),
  ];
  const g = await makeGuild(owner, "Media");
  await addToGuild(owner, friend, g);
  return { owner, friend, stranger, guildId: g.guildId };
}

async function put(c: Client, path: string, bytes: Uint8Array) {
  return SELF.fetch(`${ORIGIN}${path}`, {
    method: "PUT",
    headers: { Origin: ORIGIN, Cookie: c.cookie, "CF-Connecting-IP": c.ip, "Content-Type": "application/octet-stream" },
    body: bytes,
  });
}

describe("encrypted media in R2", () => {
  it("uploads chunks, finalizes, and members read them back; outsiders get 404", async () => {
    const { owner, friend, stranger, guildId } = await setup();
    const init = await api(owner, "POST", `/api/guilds/${guildId}/media`, { size: 3000, chunks: 1 });
    expect(init.status).toBe(201);
    const id = init.body.uploadId as string;
    const data = new Uint8Array(3000).map((_, i) => i % 251);
    expect((await put(owner, `/api/guilds/${guildId}/media/${id}/0`, data)).status).toBe(200);
    expect((await api(owner, "POST", `/api/guilds/${guildId}/media/${id}/complete`)).status).toBe(200);

    const got = await SELF.fetch(`${ORIGIN}/api/guilds/${guildId}/media/${id}/0`, {
      headers: { Cookie: friend.cookie, "CF-Connecting-IP": friend.ip },
    });
    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(data);
    expect(got.headers.get("content-disposition")).toContain("attachment");
    const out = await SELF.fetch(`${ORIGIN}/api/guilds/${guildId}/media/${id}/0`, {
      headers: { Cookie: stranger.cookie, "CF-Connecting-IP": stranger.ip },
    });
    expect(out.status).toBe(404);
  });

  it("refuses chunks nobody reserved, wrong owners, oversize chunks and unfinished downloads", async () => {
    const { owner, friend, guildId } = await setup();
    const id = (await api(owner, "POST", `/api/guilds/${guildId}/media`, { size: 100, chunks: 1 })).body.uploadId;
    const data = new Uint8Array(100);
    expect((await put(owner, `/api/guilds/${guildId}/media/${crypto.randomUUID()}/0`, data)).status).toBe(404);
    expect((await put(friend, `/api/guilds/${guildId}/media/${id}/0`, data)).status).toBe(404);
    expect((await put(owner, `/api/guilds/${guildId}/media/${id}/1`, data)).status).toBe(404);
    expect(
      (await put(owner, `/api/guilds/${guildId}/media/${id}/0`, new Uint8Array(4 * 1024 * 1024 + 17))).status,
    ).toBe(413);
    // not finalized yet: nobody can read it
    await put(owner, `/api/guilds/${guildId}/media/${id}/0`, data);
    const early = await SELF.fetch(`${ORIGIN}/api/guilds/${guildId}/media/${id}/0`, {
      headers: { Cookie: owner.cookie, "CF-Connecting-IP": owner.ip },
    });
    expect(early.status).toBe(404);
  });

  it("enforces size rules at reservation time", async () => {
    const { owner, guildId } = await setup();
    const url = `/api/guilds/${guildId}/media`;
    expect((await api(owner, "POST", url, { size: 101 * 1024 * 1024, chunks: 26 })).status).toBe(400);
    expect((await api(owner, "POST", url, { size: 10 * 1024 * 1024, chunks: 1 })).status).toBe(400);
    expect((await api(owner, "POST", url, { size: 0, chunks: 1 })).status).toBe(400);
    // 200 MiB a day per person
    expect((await api(owner, "POST", url, { size: 100 * 1024 * 1024, chunks: 25 })).status).toBe(201);
    expect((await api(owner, "POST", url, { size: 100 * 1024 * 1024, chunks: 25 })).status).toBe(201);
    expect((await api(owner, "POST", url, { size: 1024, chunks: 1 })).status).toBe(429);
  });

  it("only the uploader deletes, and deleting removes every chunk", async () => {
    const { owner, friend, guildId } = await setup();
    const id = (await api(owner, "POST", `/api/guilds/${guildId}/media`, { size: 10, chunks: 1 })).body.uploadId;
    await put(owner, `/api/guilds/${guildId}/media/${id}/0`, new Uint8Array(10));
    await api(owner, "POST", `/api/guilds/${guildId}/media/${id}/complete`);
    expect((await api(friend, "DELETE", `/api/guilds/${guildId}/media/${id}`)).status).toBe(404);
    expect((await api(owner, "DELETE", `/api/guilds/${guildId}/media/${id}`)).status).toBe(200);
    expect((await bucket.list({ prefix: `${guildId}/${id}/` })).objects).toHaveLength(0);
  });
});

describe("orphan sweep", () => {
  it("deletes unfinished uploads older than an hour by key, and keeps finished ones", async () => {
    const { owner, guildId } = await setup();
    const url = `/api/guilds/${guildId}/media`;
    const orphan = (await api(owner, "POST", url, { size: 10, chunks: 1 })).body.uploadId;
    const kept = (await api(owner, "POST", url, { size: 10, chunks: 1 })).body.uploadId;
    for (const id of [orphan, kept]) await put(owner, `${url}/${id}/0`, new Uint8Array(10));
    await api(owner, "POST", `${url}/${kept}/complete`);
    const ns = (env as any).GUILD as { get(id: unknown): unknown; idFromName(n: string): unknown };
    const stub = ns.get(ns.idFromName(guildId)) as any;
    await (runInDurableObject as any)(stub, async (instance: any) => {
      instance.sql.exec("UPDATE uploads SET created_at = ?1", Date.now() - 2 * 3_600_000);
    });
    expect(await (runDurableObjectAlarm as any)(stub)).toBe(true);
    expect(await bucket.head(`${guildId}/${orphan}/0`)).toBeNull();
    expect(await bucket.head(`${guildId}/${kept}/0`)).not.toBeNull();
  });
});

describe("upload bounds", () => {
  it("a chunk cannot be bigger than what was reserved", async () => {
    const { owner, guildId } = await setup();
    const id = (await api(owner, "POST", `/api/guilds/${guildId}/media`, { size: 100, chunks: 1 })).body.uploadId;
    const res = await put(owner, `/api/guilds/${guildId}/media/${id}/0`, new Uint8Array(5000));
    expect(res.status).toBe(413);
    expect(await bucket.head(`${guildId}/${id}/0`)).toBeNull();
  });

  it("allows only a few re-PUTs per upload", async () => {
    const { owner, guildId } = await setup();
    const id = (await api(owner, "POST", `/api/guilds/${guildId}/media`, { size: 100, chunks: 1 })).body.uploadId;
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++)
      statuses.push((await put(owner, `/api/guilds/${guildId}/media/${id}/0`, new Uint8Array(100))).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it("deleting an upload does not give the daily quota back", async () => {
    const { owner, guildId } = await setup();
    const url = `/api/guilds/${guildId}/media`;
    const big = 100 * 1024 * 1024;
    const a = (await api(owner, "POST", url, { size: big, chunks: 25 })).body.uploadId;
    const b = (await api(owner, "POST", url, { size: big, chunks: 25 })).body.uploadId;
    await api(owner, "DELETE", `${url}/${a}`);
    await api(owner, "DELETE", `${url}/${b}`);
    expect((await api(owner, "POST", url, { size: 1024, chunks: 1 })).status).toBe(429);
  });
});
