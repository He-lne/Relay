import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAccountKeys, safetyNumber } from "../../../shared/crypto/keys";
import { clearIdentity, saveIdentity } from "../identity";
import { loadSafetyNumber } from "../safety";

const wrap = () => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

beforeEach(async () => {
  await clearIdentity();
});
afterEach(() => vi.unstubAllGlobals());

describe("loadSafetyNumber", () => {
  it("fetches the contact's keys and matches the contact's own view", async () => {
    const [me, bob] = [await createAccountKeys(await wrap()), await createAccountKeys(await wrap())];
    await saveIdentity(me.identity, me.bundle);
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ x25519: bob.bundle.x25519, ed25519: bob.bundle.ed25519 })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const mine = await loadSafetyNumber("bob");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/keys/bob");
    expect(mine).toBe(await safetyNumber(me.bundle, bob.bundle));
    expect(mine).toBe(await safetyNumber(bob.bundle, me.bundle));
  });

  it("returns null when this device has no identity", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ x25519: "AA", ed25519: "AA" }))),
    );
    expect(await loadSafetyNumber("bob")).toBeNull();
  });
});
