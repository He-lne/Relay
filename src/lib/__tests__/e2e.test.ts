import { describe, expect, it } from "vitest";
import { E2E_PREFIX } from "../../../shared/types";
import { b64url, decryptText, encryptText } from "../e2e";

const newKey = () => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

describe("secret chat encryption", () => {
  it("round-trips text, including unicode and empty", async () => {
    const key = await newKey();
    for (const text of ["hello", "مرحبا 👋 bonjour é", "", "x".repeat(500)]) {
      const body = await encryptText(key, "room-1", text);
      expect(body.startsWith(E2E_PREFIX)).toBe(true);
      expect(await decryptText(key, "room-1", body)).toBe(text);
    }
  });

  it("uses a fresh IV each time and hides the exact length", async () => {
    const key = await newKey();
    const a = await encryptText(key, "r", "same");
    const b = await encryptText(key, "r", "same");
    expect(a).not.toBe(b);
    const short = await encryptText(key, "r", "a");
    const mid = await encryptText(key, "r", "a".repeat(20));
    expect(short.length).toBe(mid.length);
  });

  it("refuses another chat id, another key, tampering and plaintext", async () => {
    const key = await newKey();
    const body = await encryptText(key, "room-1", "secret");
    expect(await decryptText(key, "room-2", body)).toBeNull();
    expect(await decryptText(await newKey(), "room-1", body)).toBeNull();
    const flipped = body.slice(0, -2) + (body.endsWith("AA") ? "BB" : "AA");
    expect(await decryptText(key, "room-1", flipped)).toBeNull();
    expect(await decryptText(key, "room-1", "plain text")).toBeNull();
  });

  it("b64url is URL safe and unpadded", () => {
    expect(b64url(new Uint8Array([251, 255, 254]))).toBe("-__-");
    expect(b64url(new Uint8Array([1]))).not.toContain("=");
  });
});
