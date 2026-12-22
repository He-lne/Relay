import { describe, expect, it } from "vitest";
import { b64u, encryptPush, fromB64u } from "../webpush-crypto";

// RFC 8291 section 5 / Appendix A example.
const V = {
  plaintext: "When I grow up, I want to be a watermelon",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

const jwk = (priv: string, pub: string): JsonWebKey => {
  const p = fromB64u(pub);
  return { kty: "EC", crv: "P-256", x: b64u(p.slice(1, 33)), y: b64u(p.slice(33)), d: priv, ext: true };
};
const ecdh = { name: "ECDH", namedCurve: "P-256" };

/** The user agent's side (RFC 8291 section 3.4), written independently of the encryptor, to prove a round trip. */
async function decrypt(body: Uint8Array, uaPriv: JsonWebKey, uaPub: Uint8Array, auth: Uint8Array): Promise<Uint8Array> {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPub = body.slice(21, 21 + idlen);
  const cipher = body.slice(21 + idlen);
  const priv = await crypto.subtle.importKey("jwk", uaPriv, ecdh, false, ["deriveBits"]);
  const as = await crypto.subtle.importKey("raw", asPub, ecdh, false, []);
  const secret = await crypto.subtle.deriveBits(
    { name: "ECDH", public: as } as unknown as SubtleCryptoDeriveKeyAlgorithm,
    priv,
    256,
  );
  const te = new TextEncoder();
  const info = new Uint8Array([...te.encode("WebPush: info\0"), ...uaPub, ...asPub]);
  const h = (k: ArrayBuffer | Uint8Array) => crypto.subtle.importKey("raw", k, "HKDF", false, ["deriveBits"]);
  const ikm = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: auth, info }, await h(secret), 256);
  const prk = await h(ikm);
  const cek = await crypto.subtle.importKey(
    "raw",
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info: te.encode("Content-Encoding: aes128gcm\0") },
      prk,
      128,
    ),
    "AES-GCM",
    false,
    ["decrypt"],
  );
  const nonce = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info: te.encode("Content-Encoding: nonce\0") },
    prk,
    96,
  );
  const rec = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, cek, cipher));
  let end = rec.length;
  while (end > 0 && rec[end - 1] === 0) end--;
  expect(rec[end - 1]).toBe(2);
  return rec.slice(0, end - 1);
}

async function recipient() {
  const pair = (await crypto.subtle.generateKey(ecdh, true, ["deriveBits"])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const priv = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return { pub, priv, auth: crypto.getRandomValues(new Uint8Array(16)) };
}

describe("RFC 8291 encryptor", () => {
  it("matches the RFC golden vector byte for byte", async () => {
    const privateKey = await crypto.subtle.importKey("jwk", jwk(V.asPrivate, V.asPublic), ecdh, false, ["deriveBits"]);
    const body = await encryptPush({
      plaintext: new TextEncoder().encode(V.plaintext),
      uaPublic: fromB64u(V.uaPublic),
      authSecret: fromB64u(V.auth),
      asKeys: { publicRaw: fromB64u(V.asPublic), privateKey },
      salt: fromB64u(V.salt),
      pad: 1,
    });
    expect(b64u(body)).toBe(V.body);
  });

  it("round-trips with a random recipient and pads to a multiple of 128", async () => {
    const r = await recipient();
    const text = new TextEncoder().encode(JSON.stringify({ v: 1, k: "mention", c: crypto.randomUUID(), n: 1 }));
    const body = await encryptPush({ plaintext: text, uaPublic: r.pub, authSecret: r.auth });
    // header 21 + 65 key id, then the record (multiple of 128) plus the 16-byte GCM tag
    expect((body.length - 86 - 16) % 128).toBe(0);
    expect(new TextDecoder().decode(await decrypt(body, r.priv, r.pub, r.auth))).toBe(new TextDecoder().decode(text));
  });

  it("fails with the wrong auth secret or a flipped byte", async () => {
    const r = await recipient();
    const body = await encryptPush({ plaintext: new Uint8Array([1, 2, 3]), uaPublic: r.pub, authSecret: r.auth });
    await expect(decrypt(body, r.priv, r.pub, crypto.getRandomValues(new Uint8Array(16)))).rejects.toThrow();
    const bad = body.slice();
    bad[bad.length - 1] ^= 1;
    await expect(decrypt(bad, r.priv, r.pub, r.auth)).rejects.toThrow();
  });

  it("rejects bad keys and oversize payloads", async () => {
    const r = await recipient();
    await expect(
      encryptPush({ plaintext: new Uint8Array(1), uaPublic: r.pub.slice(1), authSecret: r.auth }),
    ).rejects.toThrow();
    await expect(
      encryptPush({ plaintext: new Uint8Array(1), uaPublic: r.pub, authSecret: r.auth.slice(1) }),
    ).rejects.toThrow();
    await expect(
      encryptPush({ plaintext: new Uint8Array(4100), uaPublic: r.pub, authSecret: r.auth }),
    ).rejects.toThrow();
  });

  it("CPU spike: 25 encryptions", async () => {
    const r = await recipient();
    const text = new TextEncoder().encode(
      JSON.stringify({ v: 1, k: "m", g: crypto.randomUUID(), c: crypto.randomUUID(), n: 1 }),
    );
    await encryptPush({ plaintext: text, uaPublic: r.pub, authSecret: r.auth }); // warm up
    const t0 = performance.now();
    for (let i = 0; i < 25; i++) await encryptPush({ plaintext: text, uaPublic: r.pub, authSecret: r.auth });
    const ms = performance.now() - t0;
    console.log(`[B2 spike] 25 encryptions: ${ms.toFixed(1)} ms wall (${(ms / 25).toFixed(2)} ms each)`);
    expect(ms).toBeLessThan(2000);
  });
});
