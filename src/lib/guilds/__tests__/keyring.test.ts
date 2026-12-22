import { beforeEach, describe, expect, it } from "vitest";
import { createAccountKeys } from "../../../../shared/crypto/keys";
import type { MemberUser, SealRow } from "../../../../shared/types/guilds";
import { Keyring, type KeyringApi, type SealBody } from "../keyring";
import { KeyChangedError, trust } from "../pins";

const G = "g1";
const C = "c1";

async function person(id: string) {
  const wrap = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const { identity, bundle } = await createAccountKeys(wrap);
  const user: MemberUser = { id, username: id, displayName: id, x25519: bundle.x25519, ed25519: bundle.ed25519 };
  return { identity, user };
}

/** A tiny in-memory server: stores seals, nothing more. */
function fakeApi(users: MemberUser[]) {
  const rows: SealRow[] = [];
  let epoch = 1;
  const store = (e: number, uploader: string, seals: SealBody[]) =>
    seals.forEach((s) =>
      rows.push({ epoch: e, sealed: s.sealed, uploader, sig: s.sig, ...{ recipient: s.recipient } }),
    );
  const api = (me: string, viewers: () => string[]): KeyringApi => ({
    keys: async () => ({
      epoch,
      keys: rows.filter((r) => (r as SealRow & { recipient: string }).recipient === me),
    }),
    members: async () => ({ members: [], users }),
    keyless: async () => ({
      users: viewers().filter(
        (v) => !rows.some((r) => (r as SealRow & { recipient: string }).recipient === v && r.epoch === epoch),
      ),
    }),
    viewers: async () => ({ users: viewers() }),
    putKeys: async (_g, _c, e, seals) => (store(e, me, seals), { inserted: seals.length }),
    rotate: async (_g, _c, expected, seals) => {
      if (expected !== epoch) throw new Error("conflict");
      epoch += 1;
      store(epoch, me, seals);
      return { epoch };
    },
  });
  return { api, rows, seed: (e: number, uploader: string, s: SealBody[]) => store(e, uploader, s) };
}

describe("Keyring", () => {
  beforeEach(() => localStorage.clear());

  it("shares the key with a newcomer who can then read", async () => {
    const [a, b] = await Promise.all([person("a"), person("b")]);
    const srv = fakeApi([a.user, b.user]);
    const ka = new Keyring(
      G,
      { userId: "a", identity: a.identity },
      srv.api("a", () => ["a", "b"]),
    );
    const { seals } = await ka.newChannelKey(C, [a.user]);
    srv.seed(1, "a", seals);
    await ka.load(C);
    const msg = await ka.encrypt(C, "hello");
    expect(await ka.shareWithKeyless(C)).toBe(1);

    const kb = new Keyring(
      G,
      { userId: "b", identity: b.identity },
      srv.api("b", () => ["a", "b"]),
    );
    await kb.load(C);
    expect(kb.hasCurrentKey(C)).toBe(true);
    expect(await kb.decrypt(C, { ...msg, authorId: "a" })).toBe("hello");
  });

  it("rejects a message replayed as another author", async () => {
    const a = await person("a");
    const srv = fakeApi([a.user]);
    const ka = new Keyring(
      G,
      { userId: "a", identity: a.identity },
      srv.api("a", () => ["a"]),
    );
    srv.seed(1, "a", (await ka.newChannelKey(C, [a.user])).seals);
    await ka.load(C);
    const msg = await ka.encrypt(C, "x");
    expect(await ka.decrypt(C, { ...msg, authorId: "mallory" })).toBeNull();
  });

  it("rotation excludes a removed member", async () => {
    const [a, b] = await Promise.all([person("a"), person("b")]);
    const srv = fakeApi([a.user, b.user]);
    const ka = new Keyring(
      G,
      { userId: "a", identity: a.identity },
      srv.api("a", () => ["a"]),
    );
    srv.seed(1, "a", (await ka.newChannelKey(C, [a.user, b.user])).seals);
    await ka.load(C);
    expect(await ka.rotate(C)).toBe(2);
    const msg = await ka.encrypt(C, "secret");
    const kb = new Keyring(
      G,
      { userId: "b", identity: b.identity },
      srv.api("b", () => ["a"]),
    );
    await kb.load(C);
    expect(await kb.decrypt(C, { ...msg, authorId: "a" })).toBeNull();
  });

  it("ignores seals from an uploader whose key changed", async () => {
    const [a, b] = await Promise.all([person("a"), person("b")]);
    const srv = fakeApi([a.user, b.user]);
    const ka = new Keyring(
      G,
      { userId: "a", identity: a.identity },
      srv.api("a", () => ["a", "b"]),
    );
    srv.seed(1, "a", (await ka.newChannelKey(C, [a.user, b.user])).seals);
    trust(a.user);
    const imposter = await person("a");
    const kb = new Keyring(
      G,
      { userId: "b", identity: b.identity },
      srv.api("b", () => ["a", "b"]),
    );
    (kb as unknown as { users: Map<string, MemberUser> }).users = new Map([["a", imposter.user]]);
    await kb.load(C);
    expect(kb.hasCurrentKey(C)).toBe(false);
  });
});

describe("pins", () => {
  beforeEach(() => localStorage.clear());
  it("pins on first use and refuses a changed key", async () => {
    const x = await person("x");
    const y = await person("x");
    trust(x.user);
    expect(() => trust(x.user)).not.toThrow();
    expect(() => trust(y.user)).toThrow(KeyChangedError);
  });
});
