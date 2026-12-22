import { describe, expect, it } from "vitest";
import { argon2id } from "@noble/hashes/argon2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { KDF } from "../../types/authV2";
import { deriveKeyBytes, deriveKeys, newSalt, AUTH_INFO, WRAP_INFO } from "../kdf";
import { fromB64url, toB64url } from "../bytes";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16));
const fill = (n: number, v: number) => new Uint8Array(n).fill(v);

describe("known answers", () => {
  it("Argon2id matches the RFC 9106 section 5.3 vector", () => {
    const tag = argon2id(fill(32, 1), fill(16, 2), {
      t: 3,
      m: 32,
      p: 4,
      dkLen: 32,
      key: fill(8, 3),
      personalization: fill(12, 4),
    });
    expect(hex(tag)).toBe("0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659");
  });

  it("HKDF-SHA256 matches RFC 5869 test case 1", () => {
    const okm = hkdf(
      sha256,
      fill(22, 0x0b),
      fromHex("000102030405060708090a0b0c"),
      fromHex("f0f1f2f3f4f5f6f7f8f9"),
      42,
    );
    expect(hex(okm)).toBe("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");
  });
});

// Cheap parameters keep the property tests fast; the production values are covered by one real derivation below.
const cheap = { m: 64, t: 1, p: 1 };

describe("derive", () => {
  it("is deterministic and splits into two different 32 byte keys", async () => {
    const salt = new Uint8Array(16).fill(7);
    const a = await deriveKeyBytes("correct horse", salt, cheap);
    const b = await deriveKeyBytes("correct horse", salt, cheap);
    expect(hex(a.auth)).toBe(hex(b.auth));
    expect(hex(a.wrap)).toBe(hex(b.wrap));
    expect(a.auth).toHaveLength(32);
    expect(a.wrap).toHaveLength(32);
    expect(hex(a.auth)).not.toBe(hex(a.wrap));
  });

  it("uses distinct info labels", () => {
    expect(AUTH_INFO).not.toBe(WRAP_INFO);
  });

  it("differs for different passwords and salts (property)", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const pw = `pw-${i}-${Math.random()}`;
      const k = await deriveKeyBytes(pw, salt, cheap);
      seen.add(hex(k.auth));
      seen.add(hex(k.wrap));
      const again = await deriveKeyBytes(pw, salt, cheap);
      expect(hex(again.auth)).toBe(hex(k.auth));
      const otherSalt = salt.slice();
      otherSalt[0] ^= 1;
      expect(hex((await deriveKeyBytes(pw, otherSalt, cheap)).auth)).not.toBe(hex(k.auth));
      expect(hex((await deriveKeyBytes(pw + "x", salt, cheap)).auth)).not.toBe(hex(k.auth));
    }
    expect(seen.size).toBe(24);
  });

  it("normalises the password (NFKC) so keyboards agree", async () => {
    const salt = new Uint8Array(16).fill(1);
    const a = await deriveKeyBytes("e\u0301", salt, cheap);
    const b = await deriveKeyBytes("\u00e9", salt, cheap);
    expect(hex(a.auth)).toBe(hex(b.auth));
  });

  it("deriveKeys returns a base64url authKey and a non-extractable AES-GCM wrapKey with the production params", async () => {
    const salt = newSalt();
    expect(salt).toHaveLength(KDF.saltBytes);
    const k = await deriveKeys("a long enough passphrase", toB64url(salt), {
      m: KDF.memoryKiB,
      t: KDF.passes,
      p: KDF.parallelism,
    });
    expect(fromB64url(k.authKey)).toHaveLength(KDF.authKeyBytes);
    expect(k.wrapKey.extractable).toBe(false);
    expect(k.wrapKey.algorithm.name).toBe("AES-GCM");
    expect(k.wrapKey.usages.sort()).toEqual(["decrypt", "encrypt"]);
  }, 30_000);

  it("rejects absurd parameters from a hostile server", async () => {
    const salt = toB64url(newSalt());
    await expect(deriveKeys("x", salt, { m: 4_000_000, t: 2, p: 1 })).rejects.toThrow();
    await expect(deriveKeys("x", salt, { m: 19456, t: 50, p: 1 })).rejects.toThrow();
    await expect(deriveKeys("x", "AAAA", { m: 19456, t: 2, p: 1 })).rejects.toThrow();
  });
});
