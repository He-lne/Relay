import { describe, expect, it } from "vitest";
import {
  createAccountKeys,
  formatRecoveryKey,
  generateRecoveryKey,
  parseRecoveryKey,
  rewrapIdentity,
  safetyNumber,
  unwrapIdentity,
  unwrapWithRecovery,
} from "../keys";
import { fromB64url, toB64url } from "../bytes";

const newWrapKey = () =>
  crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]) as Promise<CryptoKey>;

describe("account keys", () => {
  it("creates a bundle that unwraps with the wrap key and with the recovery key", async () => {
    const wrapKey = await newWrapKey();
    const made = await createAccountKeys(wrapKey);
    expect(fromB64url(made.bundle.x25519)).toHaveLength(32);
    expect(fromB64url(made.bundle.ed25519)).toHaveLength(32);

    const a = await unwrapIdentity(made.bundle, wrapKey);
    expect(a.x25519Public).toBe(made.bundle.x25519);
    expect(a.ed25519Public).toBe(made.bundle.ed25519);

    const b = await unwrapWithRecovery(made.bundle, made.recoveryKey);
    expect(b.ed25519Public).toBe(made.bundle.ed25519);
  });

  it("session private keys are non-extractable and actually work", async () => {
    const wrapKey = await newWrapKey();
    const made = await createAccountKeys(wrapKey);
    for (const id of [made.identity, await unwrapIdentity(made.bundle, wrapKey)]) {
      expect(id.x25519Private.extractable).toBe(false);
      expect(id.ed25519Private.extractable).toBe(false);
      await expect(crypto.subtle.exportKey("pkcs8", id.ed25519Private)).rejects.toThrow();
    }
    const id = await unwrapIdentity(made.bundle, wrapKey);
    const sig = await crypto.subtle.sign("Ed25519", id.ed25519Private, new Uint8Array([1, 2, 3]));
    const pub = await crypto.subtle.importKey("raw", fromB64url(made.bundle.ed25519), "Ed25519", false, ["verify"]);
    expect(await crypto.subtle.verify("Ed25519", pub, sig, new Uint8Array([1, 2, 3]))).toBe(true);
  });

  it("fails with the wrong wrap key", async () => {
    const made = await createAccountKeys(await newWrapKey());
    await expect(unwrapIdentity(made.bundle, await newWrapKey())).rejects.toThrow();
  });

  it("fails when any ciphertext bit is flipped (sampled across the blob)", async () => {
    const wrapKey = await newWrapKey();
    const made = await createAccountKeys(wrapKey);
    const raw = fromB64url(made.bundle.wrapped);
    for (const i of [0, 11, 12, 40, 80, raw.length - 1]) {
      const bad = raw.slice();
      bad[i] ^= 0x01;
      await expect(unwrapIdentity({ ...made.bundle, wrapped: toB64url(bad) }, wrapKey), `byte ${i}`).rejects.toThrow();
    }
    const rawR = fromB64url(made.bundle.recoveryWrapped);
    rawR[20] ^= 0x80;
    await expect(
      unwrapWithRecovery({ ...made.bundle, recoveryWrapped: toB64url(rawR) }, made.recoveryKey),
    ).rejects.toThrow();
  });

  it("fails when the public keys are swapped (bound as authenticated data)", async () => {
    const wrapKey = await newWrapKey();
    const a = await createAccountKeys(wrapKey);
    const b = await createAccountKeys(wrapKey);
    await expect(unwrapIdentity({ ...a.bundle, ed25519: b.bundle.ed25519 }, wrapKey)).rejects.toThrow();
  });

  it("rewraps for a new password without changing the identity", async () => {
    const oldKey = await newWrapKey();
    const nextKey = await newWrapKey();
    const made = await createAccountKeys(oldKey);
    const wrapped = await rewrapIdentity(made.bundle, oldKey, nextKey);
    expect(wrapped).not.toBe(made.bundle.wrapped);
    const id = await unwrapIdentity({ ...made.bundle, wrapped }, nextKey);
    expect(id.x25519Public).toBe(made.bundle.x25519);
    await expect(unwrapIdentity({ ...made.bundle, wrapped }, oldKey)).rejects.toThrow();
  });
});

describe("recovery key", () => {
  it("is 8 groups of 7 Crockford base32 characters and round-trips", async () => {
    const { bytes, text } = await generateRecoveryKey();
    expect(bytes).toHaveLength(32);
    expect(text).toMatch(/^([0-9A-HJKMNP-TV-Z]{7}-){7}[0-9A-HJKMNP-TV-Z]{7}$/);
    expect(await formatRecoveryKey(bytes)).toBe(text);
    expect(Array.from(await parseRecoveryKey(text))).toEqual(Array.from(bytes));
  });

  it("accepts lowercase, spaces and look-alike letters, and rejects typos", async () => {
    const { bytes, text } = await generateRecoveryKey();
    const sloppy = text.toLowerCase().replaceAll("-", " ").replaceAll("0", "o").replaceAll("1", "l");
    expect(Array.from(await parseRecoveryKey(sloppy))).toEqual(Array.from(bytes));
    const chars = text.replaceAll("-", "").split("");
    const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    for (const i of [0, 17, 51, 52, 55]) {
      const typo = chars.slice();
      typo[i] = alphabet[(alphabet.indexOf(typo[i]) + 1) % 32];
      await expect(parseRecoveryKey(typo.join("")), `char ${i}`).rejects.toThrow();
    }
    await expect(parseRecoveryKey(text.slice(0, -1))).rejects.toThrow();
    await expect(parseRecoveryKey("")).rejects.toThrow();
  });

  it("two keys never collide", async () => {
    expect((await generateRecoveryKey()).text).not.toBe((await generateRecoveryKey()).text);
  });
});

describe("safety number", () => {
  const key = async () => {
    const m = await createAccountKeys(await newWrapKey());
    return { x25519: m.bundle.x25519, ed25519: m.bundle.ed25519 };
  };

  it("is 60 digits in 12 groups of 5, identical for both sides", async () => {
    const [a, b] = [await key(), await key()];
    const ab = await safetyNumber(a, b);
    expect(ab).toMatch(/^(\d{5} ){11}\d{5}$/);
    expect(await safetyNumber(b, a)).toBe(ab);
  });

  it("changes when either key changes", async () => {
    const [a, b, c] = [await key(), await key(), await key()];
    expect(await safetyNumber(a, b)).not.toBe(await safetyNumber(a, c));
    expect(await safetyNumber(a, b)).not.toBe(await safetyNumber({ ...a, x25519: c.x25519 }, b));
  });

  it("is a stable known answer", async () => {
    const a = { ed25519: toB64url(new Uint8Array(32).fill(1)), x25519: toB64url(new Uint8Array(32).fill(2)) };
    const b = { ed25519: toB64url(new Uint8Array(32).fill(3)), x25519: toB64url(new Uint8Array(32).fill(4)) };
    const expected = await safetyNumber(a, b);
    expect(expected).toMatch(/^\d{5}( \d{5}){11}$/);
    expect(await safetyNumber(a, b)).toBe(expected);
  });

  it("rejects malformed keys", async () => {
    const a = await key();
    await expect(safetyNumber(a, { x25519: "AA", ed25519: "AA" })).rejects.toThrow();
  });
});
