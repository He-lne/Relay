import { describe, expect, it } from "vitest";
import { MemoryStorage, SearchIndex } from "../searchIndex";
import { matches, parseQuery, runSearch, snippet, type IndexedMessage, type SearchContext } from "../searchQuery";

const none = { users: [], roles: [], everyone: false };
const ctx: SearchContext = {
  namesOf: (id) => ({ u1: ["alice", "Alice A"], u2: ["bob"] })[id] ?? [],
  channelName: (id) => ({ c1: "general", c2: "dev-talk" })[id] ?? "",
};
const msg = (o: Partial<IndexedMessage> = {}): IndexedMessage => ({
  guildId: "g",
  channelId: "c1",
  id: 1,
  authorId: "u1",
  text: "Hello World",
  createdAt: Date.UTC(2026, 0, 15, 12),
  mentions: none,
  ...o,
});
const ok = (q: string, m = msg()) => matches(m, parseQuery(q), ctx);

describe("parseQuery", () => {
  it("splits operators and free text", () => {
    const q = parseQuery('from:@Alice in:#general has:link hello "big world" before:2026-02-01 after:2026-01-01');
    expect(q.from).toEqual(["alice"]);
    expect(q.in).toEqual(["general"]);
    expect(q.has).toEqual(["link"]);
    expect(q.terms).toEqual(["hello", "big world"]);
    expect(q.before).toBe(Date.UTC(2026, 1, 1));
    expect(q.after).toBe(Date.UTC(2026, 0, 2));
  });
  it("treats bad operators and dates as plain text", () => {
    const q = parseQuery("has:pizza before:2026-13-40 foo:bar");
    expect(q.terms).toEqual(["has:pizza", "before:2026-13-40", "foo:bar"]);
    expect(q.has).toEqual([]);
    expect(q.before).toBeNull();
  });
  it("supports quoted operator values", () => {
    expect(parseQuery('from:"Alice A"').from).toEqual(["alice a"]);
  });
});

describe("matches", () => {
  it("is case-insensitive substring", () => {
    expect(ok("WORLD")).toBe(true);
    expect(ok("hello nope")).toBe(false);
  });
  it("filters by author, channel and dates", () => {
    expect(ok("from:ali")).toBe(true);
    expect(ok("from:bob")).toBe(false);
    expect(ok("in:gen")).toBe(true);
    expect(ok("in:dev")).toBe(false);
    expect(ok("before:2026-01-15")).toBe(false);
    expect(ok("before:2026-01-16")).toBe(true);
    expect(ok("after:2026-01-15")).toBe(false);
    expect(ok("after:2026-01-14")).toBe(true);
  });
  it("filters has: and mentions:", () => {
    expect(ok("has:link", msg({ text: "see https://x.dev" }))).toBe(true);
    expect(ok("has:link")).toBe(false);
    expect(ok("has:code", msg({ text: "run `ls`" }))).toBe(true);
    expect(ok("has:mention", msg({ mentions: { ...none, users: ["u2"] } }))).toBe(true);
    expect(ok("mentions:bob", msg({ mentions: { ...none, users: ["u2"] } }))).toBe(true);
    expect(ok("mentions:alice", msg({ mentions: { ...none, users: ["u2"] } }))).toBe(false);
    expect(ok("mentions:everyone", msg({ mentions: { ...none, everyone: true } }))).toBe(true);
  });
});

describe("runSearch", () => {
  it("returns nothing for an empty query", async () => {
    expect(await runSearch(async () => {}, parseQuery("  "), ctx)).toEqual([]);
  });
  it("caps at 100, newest first", async () => {
    const all = Array.from({ length: 450 }, (_, i) => msg({ id: i + 1, createdAt: 1000 + i, text: "needle" }));
    const out = await runSearch(async (v) => all.forEach(v), parseQuery("needle"), ctx);
    expect(out).toHaveLength(100);
    expect(out[0].id).toBe(450);
    expect(out[99].id).toBe(351);
  });
});

describe("snippet", () => {
  it("marks hits as separate segments", () => {
    expect(snippet("say Hello there", ["hello"])).toEqual([
      { text: "say ", hit: false },
      { text: "Hello", hit: true },
      { text: " there", hit: false },
    ]);
  });
  it("trims long text with ellipses", () => {
    const s = snippet("a".repeat(200) + " target " + "b".repeat(200), ["target"]);
    expect(s[0].text).toBe("…");
    expect(s.at(-1)?.text).toBe("…");
    expect(s.some((x) => x.hit && x.text === "target")).toBe(true);
  });
});

describe("SearchIndex removal", () => {
  it("forgets removed messages (moderator delete, bulk delete) so search cannot show them", async () => {
    const store = new MemoryStorage();
    const idx = new SearchIndex(store);
    const msg = (id: number) => ({
      id,
      authorId: "u",
      text: "hello " + id,
      createdAt: id,
      mentions: { users: [], roles: [], everyone: false },
    });
    await idx.add("g", "c", [msg(1), msg(2), msg(3)]);
    await idx.add("g", "other", [msg(2)]);
    await idx.remove("g", "c", [1, 3]);
    const seen: string[] = [];
    await idx.scan("g", (m) => seen.push(m.channelId + ":" + m.id));
    expect(seen.sort()).toEqual(["c:2", "other:2"]);
    await expect(idx.remove("g", "c", [])).resolves.toBeUndefined();
  });
});

describe("SearchIndex", () => {
  const inc = (id: number, createdAt: number, text = "t") => ({ id, authorId: "u1", text, createdAt, mentions: none });
  it("stores, dedupes by key and scans per server", async () => {
    const idx = new SearchIndex(new MemoryStorage());
    await idx.add("g", "c1", [inc(1, 1, "a"), inc(1, 1, "a edited"), inc(2, 2)]);
    await idx.add("other", "c1", [inc(1, 1)]);
    const seen: string[] = [];
    await idx.scan("g", (m) => seen.push(m.text));
    expect(seen.sort()).toEqual(["a edited", "t"]);
  });
  it("evicts the oldest beyond the cap and skips empty text", async () => {
    const store = new MemoryStorage();
    const idx = new SearchIndex(store, 3);
    await idx.add("g", "c1", [inc(1, 10), inc(2, 20), inc(3, 30), inc(4, 40), inc(5, 50, "")]);
    expect([...store.map.values()].map((m) => m.id).sort()).toEqual([2, 3, 4]);
  });
  it("wipes", async () => {
    const store = new MemoryStorage();
    const idx = new SearchIndex(store);
    await idx.add("g", "c1", [inc(1, 1)]);
    await idx.wipe();
    expect(await store.count()).toBe(0);
  });
});

describe("sealed search index rows", () => {
  const doc = {
    guildId: "g",
    channelId: "c",
    id: 1,
    authorId: "u",
    text: "SEALED-CANARY hello",
    createdAt: 5,
    mentions: {},
  } as never;
  it("keeps the text out of the stored row and opens only with the right key", async () => {
    const { sealDoc, openDoc } = await import("../searchIndex");
    const { deriveSealKey } = await import("../../offline/seal");
    const key = await deriveSealKey("1234", new Uint8Array(16));
    const row = await sealDoc(doc, key);
    expect(JSON.stringify(row)).not.toContain("SEALED-CANARY");
    expect(row).toMatchObject({ guildId: "g", channelId: "c", id: 1, createdAt: 5 });
    expect((await openDoc(row, key))?.text).toBe("SEALED-CANARY hello");
    expect(await openDoc(row, null)).toBeNull();
    expect(await openDoc(row, await deriveSealKey("9999", new Uint8Array(16)))).toBeNull();
    expect((await openDoc(doc, null))?.text).toContain("hello"); // unsealed legacy row stays readable
  });
});
