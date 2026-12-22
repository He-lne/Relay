import { env } from "cloudflare:test";
import { vi } from "vitest";
import type { Env } from "../env";
import { b64u } from "../webpush-crypto";

export const testEnv = env as unknown as Env;
export const db = testEnv.DB;

export interface Device {
  endpoint: string;
  p256dh: string;
  auth: string;
  priv: JsonWebKey;
  pub: Uint8Array;
  authRaw: Uint8Array;
}

/** A browser push subscription (real keys so the body can be decrypted), on an allowed push host. */
export async function makeDevice(host = "fcm.googleapis.com"): Promise<Device> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const authRaw = crypto.getRandomValues(new Uint8Array(16));
  return {
    endpoint: `https://${host}/fcm/send/${crypto.randomUUID()}`,
    p256dh: b64u(pub),
    auth: b64u(authRaw),
    priv: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey,
    pub,
    authRaw,
  };
}

export async function insertDevice(userId: string, d: Device, extra: { lastSeen?: number; label?: string } = {}) {
  const now = Date.now();
  await db
    .prepare(
      "INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at, last_seen, label) VALUES (?1,?2,?3,?4,?5,?6,?7)",
    )
    .bind(d.endpoint, userId, d.p256dh, d.auth, now, extra.lastSeen ?? now, extra.label ?? "")
    .run();
}

export interface Captured {
  url: string;
  headers: Headers;
  body: Uint8Array;
}

/** Replaces global fetch for push endpoints; `answer` picks the status per URL (default 201). */
export function mockPushFetch(answer: (url: string) => number | Response = () => 201) {
  const calls: Captured[] = [];
  const real = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    if (!/fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com/.test(url))
      return real(input as RequestInfo, init);
    const body = init?.body instanceof Uint8Array ? init.body : new Uint8Array(0);
    calls.push({ url, headers: new Headers(init?.headers), body });
    const a = answer(url);
    return a instanceof Response ? a : new Response(null, { status: a });
  });
  return { calls, spy };
}
