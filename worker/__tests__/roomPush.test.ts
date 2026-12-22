import { afterEach, describe, expect, it, vi } from "vitest";
import { acceptedDm, connectRoom, register } from "./helpers";
import { db, insertDevice, makeDevice, mockPushFetch } from "./push-helpers";

afterEach(() => vi.restoreAllMocks());
const name = () => "rp" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);

describe("legacy room push (B7)", () => {
  it("an offline DM recipient gets an encrypted, id-only push through the new sender", async () => {
    const a = await register(name());
    const b = await register(name());
    const roomId = await acceptedDm(a, b);
    const dev = await makeDevice();
    await insertDevice(b.userId!, dev);
    const m = mockPushFetch();
    const wa = await connectRoom(a, roomId);
    wa.ws!.send(JSON.stringify({ type: "send", clientId: "c1", body: "my secret dm text" }));
    await vi.waitFor(() => expect(m.calls.length).toBe(1), { timeout: 3000 });
    const c = m.calls[0];
    expect(c.url).toBe(dev.endpoint);
    expect(c.headers.get("content-encoding")).toBe("aes128gcm");
    expect(c.headers.get("urgency")).toBe("high");
    expect(c.headers.get("topic")).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(c.body.length).toBeGreaterThan(100);
    expect(new TextDecoder("latin1").decode(c.body)).not.toContain("secret");
    wa.ws!.close();
  });

  it("a muted recipient is not pushed", async () => {
    const a = await register(name());
    const b = await register(name());
    const roomId = await acceptedDm(a, b);
    await insertDevice(b.userId!, await makeDevice());
    const m = mockPushFetch();

    await db
      .prepare("UPDATE room_members SET muted_until = ?1 WHERE room_id = ?2 AND user_id = ?3")
      .bind(Date.now() + 3_600_000, roomId, b.userId)
      .run();
    const wa = await connectRoom(a, roomId);
    wa.ws!.send(JSON.stringify({ type: "send", clientId: "c2", body: "hi" }));
    await new Promise((r) => setTimeout(r, 300));
    expect(m.calls.length).toBe(0);
    wa.ws!.close();
  });
});
