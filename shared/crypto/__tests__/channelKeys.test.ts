import { describe, expect, it } from "vitest";
import {
  decryptMessage,
  encryptMessage,
  newEpochKey,
  openEpochKey,
  sealEpochKey,
  type MessageContext,
  type SealContext,
} from "../channelKeys";
import { E2E_RE } from "../../types";

async function identity() {
  const kp = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer);
  return { priv: kp.privateKey, pub };
}

const seal = (recipientPub: Uint8Array): SealContext => ({
  guildId: "g1",
  channelId: "c1",
  epoch: 3,
  recipientId: "u-bob",
  recipientPub,
});
const msg: MessageContext = {
  guildId: "g1",
  channelId: "c1",
  epoch: 3,
  authorId: "u-alice",
  kind: "text",
  clientId: "m-1",
};

describe("epoch key sealing", () => {
  it("seals to a member and only that member opens it", async () => {
    const bob = await identity();
    const eve = await identity();
    const key = newEpochKey();
    const sealed = await sealEpochKey(key, seal(bob.pub));
    expect(await openEpochKey(sealed, seal(bob.pub), bob.priv)).toEqual(key);
    await expect(openEpochKey(sealed, seal(bob.pub), eve.priv)).rejects.toThrow();
  });

  it("the seal is bound to guild, channel, epoch, recipient and key", async () => {
    const bob = await identity();
    const other = await identity();
    const sealed = await sealEpochKey(newEpochKey(), seal(bob.pub));
    for (const change of [
      { guildId: "g2" },
      { channelId: "c2" },
      { epoch: 4 },
      { recipientId: "u-mallory" },
      { recipientPub: other.pub },
    ]) {
      await expect(openEpochKey(sealed, { ...seal(bob.pub), ...change }, bob.priv)).rejects.toThrow();
    }
  });

  it("sealing the same key twice gives different blobs", async () => {
    const bob = await identity();
    const key = newEpochKey();
    expect(await sealEpochKey(key, seal(bob.pub))).not.toBe(await sealEpochKey(key, seal(bob.pub)));
  });
});

describe("channel messages", () => {
  it("round-trips and matches the wire format the server accepts", async () => {
    const key = newEpochKey();
    const wire = await encryptMessage(key, "hello 👋 مرحبا", msg);
    expect(wire).toMatch(E2E_RE);
    expect(wire).not.toContain("hello");
    expect(await decryptMessage(key, wire, msg)).toBe("hello 👋 مرحبا");
  });

  it("a tampered message, a wrong key or any changed context fails", async () => {
    const key = newEpochKey();
    const wire = await encryptMessage(key, "secret", msg);
    const flipped = wire.slice(0, -2) + (wire.endsWith("AA") ? "BB" : "AA");
    await expect(decryptMessage(key, flipped, msg)).rejects.toThrow();
    await expect(decryptMessage(newEpochKey(), wire, msg)).rejects.toThrow();
    for (const change of [
      { guildId: "g2" },
      { channelId: "c2" },
      { epoch: 2 },
      { authorId: "u-eve" },
      { kind: "edit" },
      { clientId: "m-2" },
    ]) {
      await expect(decryptMessage(key, wire, { ...msg, ...change })).rejects.toThrow();
    }
  });

  it("uses a fresh nonce every time", async () => {
    const key = newEpochKey();
    const a = await encryptMessage(key, "same", msg);
    const b = await encryptMessage(key, "same", msg);
    expect(a.split(".")[1]).not.toBe(b.split(".")[1]);
  });

  it("refuses messages that are too long for one frame", async () => {
    await expect(encryptMessage(newEpochKey(), "x".repeat(30_000), msg)).rejects.toThrow();
  });
});

describe("seal signatures", () => {
  it("verify for the uploader's key and fail for any change", async () => {
    const { signSeal, verifySeal } = await import("../channelKeys");
    const kp = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const pub = new Uint8Array((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer);
    const other = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const otherPub = new Uint8Array((await crypto.subtle.exportKey("raw", other.publicKey)) as ArrayBuffer);
    const c = { guildId: "g", channelId: "c", epoch: 1, recipientId: "u", sealed: "abc" };
    const sig = await signSeal(kp.privateKey, c);
    expect(await verifySeal(pub, sig, c)).toBe(true);
    expect(await verifySeal(otherPub, sig, c)).toBe(false);
    expect(await verifySeal(pub, sig, { ...c, epoch: 2 })).toBe(false);
    expect(await verifySeal(pub, sig, { ...c, sealed: "abd" })).toBe(false);
    expect(await verifySeal(pub, "!!", c)).toBe(false);
  });
});
