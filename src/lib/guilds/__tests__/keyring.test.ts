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
    seals.forEach((s) => rows.push({ epoch: e, sealed: s.sealed, uploader, sig: s.sig, recipient: s.recipient }));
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
    putKeys: async (_g, _c, e, seals, check) => (
      calls.putKeys.push(check),
      store(e, me, seals),
      { inserted: seals.length }
    ),
    rotate: async (_g, _c, expected, seals, check) => {
      if (expected !== epoch) throw new Error("conflict");
      calls.rotate.push(check);
      epoch += 1;
      store(epoch, me, seals);
      return { epoch };
    },
    reject: async (_g, _c, b) => void calls.reject.push(b),
  });
  const calls = {
    putKeys: [] as (string | undefined)[],
    rotate: [] as (string | undefined)[],
    reject: [] as unknown[],
  };
  return {
    api,
    rows,
    calls,
    seed: (e: number, uploader: string, s: SealBody[], keyCheck?: string) => {
      store(e, uploader, s);
      if (keyCheck) rows.slice(-s.length).forEach((r) => (r.keyCheck = keyCheck));
    },
  };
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

describe("Keyring key check (seal poisoning)", () => {
  beforeEach(() => localStorage.clear());

  it("sends the key check on share and rotate, and it matches what the creator published", async () => {
    const [a, b] = await Promise.all([person("a"), person("b")]);
    const srv = fakeApi([a.user, b.user]);
    const ka = new Keyring(
      G,
      { userId: "a", identity: a.identity },
      srv.api("a", () => ["a", "b"]),
    );
    const made = await ka.newChannelKey(C, [a.user]);
    expect(made.keyCheck).toMatch(/^[A-Za-z0-9_-]{43}$/);
    srv.seed(1, "a", made.seals, made.keyCheck);
    await ka.load(C);
    await ka.shareWithKeyless(C);
    expect(srv.calls.putKeys).toEqual([made.keyCheck]);
    await ka.rotate(C);
    expect(srv.calls.rotate).toHaveLength(1);
    expect(srv.calls.rotate[0]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(srv.calls.rotate[0]).not.toBe(made.keyCheck);
  });

  it("a seal that fails the check is not installed, is rejected once, and a good re-seal then works", async () => {
    const [a, b] = await Promise.all([person("a"), person("b")]);
    const srv = fakeApi([a.user, b.user]);
    const real = new Keyring(
      G,
      { userId: "a", identity: a.identity },
      srv.api("a", () => ["a", "b"]),
    );
    const good = await real.newChannelKey(C, [a.user, b.user]);
    // The same uploader seals a different key for b: valid signature, wrong key.
    const garbage = await new Keyring(
      G,
      { userId: "a", identity: a.identity },
      srv.api("a", () => ["a", "b"]),
    ).newChannelKey(C, [b.user]);
    srv.seed(1, "a", garbage.seals, good.keyCheck);
    const kb = new Keyring(
      G,
      { userId: "b", identity: b.identity },
      srv.api("b", () => ["a", "b"]),
    );
    await kb.load(C);
    expect(kb.hasCurrentKey(C)).toBe(false);
    expect(srv.calls.reject).toEqual([{ epoch: 1, uploader: "a" }]);
    await kb.load(C);
    expect(srv.calls.reject).toHaveLength(1);
    // Someone holding the real key seals it again (as a new row from another uploader).
    srv.rows.length = 0;
    srv.seed(1, "a", good.seals, good.keyCheck);
    const kb2 = new Keyring(
      G,
      { userId: "b", identity: b.identity },
      srv.api("b", () => ["a", "b"]),
    );
    await kb2.load(C);
    expect(kb2.hasCurrentKey(C)).toBe(true);
  });

  it("old epochs without a check still open (old clients)", async () => {
    const [a, b] = await Promise.all([person("a"), person("b")]);
    const srv = fakeApi([a.user, b.user]);
    const ka = new Keyring(
      G,
      { userId: "a", identity: a.identity },
      srv.api("a", () => ["a", "b"]),
    );
    srv.seed(1, "a", (await ka.newChannelKey(C, [a.user, b.user])).seals);
    const kb = new Keyring(
      G,
      { userId: "b", identity: b.identity },
      srv.api("b", () => ["a", "b"]),
    );
    await kb.load(C);
    expect(kb.hasCurrentKey(C)).toBe(true);
    expect(srv.calls.reject).toHaveLength(0);
  });

  it("decryptSnapshot opens a stored row with the key for its epoch (loading the channel first)", async () => {
    const a = await person("a");
    const srv = fakeApi([a.user]);
    const ka = new Keyring(
      G,
      { userId: "a", identity: a.identity },
      srv.api("a", () => ["a"]),
    );
    const made = await ka.newChannelKey(C, [a.user]);
    srv.seed(1, "a", made.seals, made.keyCheck);
    await ka.load(C);
    const msg = await ka.encrypt(C, "reported text");
    const fresh = new Keyring(
      G,
      { userId: "a", identity: a.identity },
      srv.api("a", () => ["a"]),
    );
    expect(await fresh.decryptSnapshot(C, { ...msg, authorId: "a" })).toBe("reported text");
    expect(await fresh.decryptSnapshot(C, { ...msg, epoch: 9, authorId: "a" })).toBeNull();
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
