import { describe, expect, it } from "vitest";
import { shareDraft } from "../share";

describe("share draft", () => {
  it("joins title, text and link without repeating one inside another", () => {
    expect(shareDraft({ title: "A page", text: "look", url: "https://x.test/" })).toBe("A page\nlook\nhttps://x.test/");
    expect(shareDraft({ title: "", text: "see https://x.test/", url: "https://x.test/" })).toBe("see https://x.test/");
    expect(shareDraft({ title: " ", text: "", url: "" })).toBe("");
    expect(shareDraft({ title: "x", text: "y".repeat(5000), url: "" }).length).toBe(4000);
  });
});

import { shareIdFromUrl } from "../share";
describe("share id in the URL", () => {
  it("accepts only an id", () => {
    const id = "22222222-2222-4222-8222-222222222222";
    expect(shareIdFromUrl(`https://x.test/?share=${id}`)).toBe(id);
    expect(shareIdFromUrl("https://x.test/?share=../../x")).toBeNull();
    expect(shareIdFromUrl("https://x.test/")).toBeNull();
  });
});

import { MemoryBackend } from "../offline/db";
import { purgeShares, SHARE_TTL_MS } from "../share";
describe("share purge", () => {
  const seed = async () => {
    const db = new MemoryBackend();
    await db.put("share", [
      { id: "old", createdAt: 0 },
      { id: "fresh", createdAt: SHARE_TTL_MS },
      { id: "waiting", createdAt: SHARE_TTL_MS },
    ]);
    return db;
  };
  const ids = async (db: MemoryBackend) => (await db.all<{ id: string }>("share")).map((r) => r.id).sort();
  it("at boot removes only expired items", async () => {
    const db = await seed();
    await purgeShares({ expiredOnly: true, now: SHARE_TTL_MS + 1, keep: null }, db);
    expect(await ids(db)).toEqual(["fresh", "waiting"]);
  });
  it("on lock removes everything except the item the address bar still points at", async () => {
    const db = await seed();
    await purgeShares({ keep: "waiting" }, db);
    expect(await ids(db)).toEqual(["waiting"]);
  });
});
