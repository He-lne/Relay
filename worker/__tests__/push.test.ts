import { afterEach, describe, expect, it, vi } from "vitest";
import { PUSH_FANOUT_CAP, type PushPayload } from "../../shared/push";
import { prunePush, resetPushState, sendPush } from "../push";
import { notePush } from "../usage";
import { api, register } from "./helpers";
import { db, insertDevice, makeDevice, mockPushFetch, testEnv } from "./push-helpers";

const payload: PushPayload = {
  v: 1,
  k: "mention",
  g: crypto.randomUUID(),
  c: crypto.randomUUID(),
  n: 1,
};
afterEach(() => vi.restoreAllMocks());

async function users(n: number) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(await register("pu" + crypto.randomUUID().slice(0, 8)));
  return out;
}

describe("sendPush", () => {
  it("caps at 25 requests for 60 targets and sets the push headers", async () => {
    const [u] = await users(1);
    const devices = await Promise.all(Array.from({ length: 60 }, () => makeDevice()));
    for (const d of devices.slice(0, 5)) await insertDevice(u.userId!, d);
    const m = mockPushFetch();
    const stats = await sendPush(testEnv, devices, payload, { topic: "T".repeat(22), urgency: "high" });
    expect(m.calls).toHaveLength(PUSH_FANOUT_CAP);
    expect(stats).toMatchObject({ sent: 25, dropped: 35, dead: 0, failed: 0 });
    const h = m.calls[0].headers;
    expect(h.get("content-encoding")).toBe("aes128gcm");
    expect(h.get("ttl")).toBe("3600");
    expect(h.get("urgency")).toBe("high");
    expect(h.get("topic")).toBe("T".repeat(22));
    expect(h.get("authorization")).toMatch(/^vapid t=.+\..+\..+, k=.+/);
  });

  it("never sends the plaintext, and no D1 write happens when all sends succeed", async () => {
    const d = await makeDevice();
    const m = mockPushFetch();
    const run = vi.spyOn(testEnv.DB, "batch");
    await sendPush(testEnv, [d], payload);
    const text = new TextDecoder("latin1").decode(m.calls[0].body);
    expect(text).not.toContain(payload.c);
    expect(text).not.toContain("mention");
    expect((m.calls[0].body.length - 86 - 16) % 128).toBe(0);
    expect(run).not.toHaveBeenCalled();
  });

  it("410 deletes the row, 400 counts a failure and deletes at 5, 5xx is ignored", async () => {
    const [u] = await users(1);
    const gone = await makeDevice();
    const denied = await makeDevice("updates.push.services.mozilla.com");
    const busy = await makeDevice("wns2-par02p.notify.windows.com");
    for (const d of [gone, denied, busy]) await insertDevice(u.userId!, d);
    mockPushFetch((url) => (url === gone.endpoint ? 410 : url === denied.endpoint ? 400 : 503));
    const stats = await sendPush(testEnv, [gone, denied, busy], payload);
    expect(stats).toMatchObject({ sent: 0, dead: 1, failed: 1, dropped: 1 });
    const rows = await db
      .prepare("SELECT endpoint, fail_count AS f FROM push_subscriptions WHERE user_id = ?1")
      .bind(u.userId)
      .all<{ endpoint: string; f: number }>();
    expect(rows.results.find((r) => r.endpoint === gone.endpoint)).toBeUndefined();
    expect(rows.results.find((r) => r.endpoint === denied.endpoint)?.f).toBe(1);
    expect(rows.results.find((r) => r.endpoint === busy.endpoint)?.f).toBe(0);
    for (let i = 0; i < 4; i++) await sendPush(testEnv, [denied], payload);
    expect(
      await db.prepare("SELECT 1 FROM push_subscriptions WHERE endpoint = ?1").bind(denied.endpoint).first(),
    ).toBeNull();
  });

  it("401/403 is a service fault: the host is backed off and no subscription is counted or deleted", async () => {
    resetPushState();
    const [u] = await users(1);
    const ds = [await makeDevice(), await makeDevice(), await makeDevice()];
    for (const d of ds) await insertDevice(u.userId!, d);
    const m = mockPushFetch(() => 403);
    for (let i = 0; i < 6; i++) await sendPush(testEnv, ds, payload);
    expect(m.calls).toHaveLength(3); // the first round only, then the host is skipped
    const rows = await db
      .prepare("SELECT fail_count AS f FROM push_subscriptions WHERE user_id = ?1")
      .bind(u.userId)
      .all<{ f: number }>();
    expect(rows.results).toHaveLength(3);
    expect(rows.results.every((r) => r.f === 0)).toBe(true);
  });

  it("a redirect is never followed and counts as a failure; unusable keys count as failures", async () => {
    resetPushState();
    const [u] = await users(1);
    const redir = await makeDevice();
    const broken = { ...(await makeDevice()), p256dh: "AAAA" };
    for (const d of [redir, broken]) await insertDevice(u.userId!, d);
    const m = mockPushFetch((url) =>
      url === redir.endpoint
        ? new Response(null, { status: 307, headers: { Location: "https://evil.example/" } })
        : 201,
    );
    const stats = await sendPush(testEnv, [redir, broken], payload);
    expect(stats).toMatchObject({ sent: 0, failed: 2 });
    expect(m.calls).toHaveLength(1);
    const init = m.spy.mock.calls[0][1] as RequestInit;
    expect(init.redirect).toBe("manual");
    const rows = await db
      .prepare("SELECT fail_count AS f FROM push_subscriptions WHERE user_id = ?1")
      .bind(u.userId)
      .all<{ f: number }>();
    expect(rows.results.map((r) => r.f)).toEqual([1, 1]);
  });

  it("deleting at the limit only touches the endpoints just updated", async () => {
    resetPushState();
    const [u] = await users(1);
    const old = await makeDevice();
    const bad = await makeDevice();
    await insertDevice(u.userId!, old);
    await insertDevice(u.userId!, bad);
    await db.prepare("UPDATE push_subscriptions SET fail_count = 9 WHERE endpoint = ?1").bind(old.endpoint).run();
    mockPushFetch((url) => (url === bad.endpoint ? 400 : 201));
    await sendPush(testEnv, [bad], payload);
    const left = await db.prepare("SELECT endpoint FROM push_subscriptions WHERE user_id = ?1").bind(u.userId).all();
    expect(left.results).toHaveLength(2); // `old` (fail_count 9) is not in this batch, so it stays
    expect(left.results.some((r: any) => r.endpoint === old.endpoint)).toBe(true);
  });

  it("429 backs the host off for later sends", async () => {
    resetPushState();
    const a = await makeDevice();
    const b = await makeDevice();
    const m = mockPushFetch(() => new Response(null, { status: 429, headers: { "Retry-After": "120" } }));
    await sendPush(testEnv, [a], payload);
    const second = await sendPush(testEnv, [b], payload);
    expect(m.calls).toHaveLength(1);
    expect(second.dropped).toBe(1);
  });

  it("is a no-op without devices", async () => {
    const m = mockPushFetch();
    expect(await sendPush(testEnv, [], payload)).toEqual({ sent: 0, dropped: 0, dead: 0, failed: 0 });
    expect(m.calls).toHaveLength(0);
  });
});

describe("push counters", () => {
  it("are batched: small counts stay in memory", async () => {
    const before = await db.prepare("SELECT COALESCE(SUM(push_sent),0) AS n FROM usage_daily").first<{ n: number }>();
    await notePush(testEnv, { sent: 3, dropped: 0, dead: 0 });
    const mid = await db.prepare("SELECT COALESCE(SUM(push_sent),0) AS n FROM usage_daily").first<{ n: number }>();
    expect(mid!.n).toBe(before!.n);
    await notePush(testEnv, { sent: 30, dropped: 2, dead: 1 });
    const after = await db.prepare("SELECT COALESCE(SUM(push_sent),0) AS n FROM usage_daily").first<{ n: number }>();
    expect(after!.n).toBe(before!.n + 33);
  });
});

describe("push device routes", () => {
  const sub = (d: { endpoint: string; p256dh: string; auth: string }, label?: string) => ({
    endpoint: d.endpoint,
    keys: { p256dh: d.p256dh, auth: d.auth },
    ...(label ? { label } : {}),
  });

  it("subscribe with a label, list, and delete by id; other users get 404", async () => {
    const [a, b] = await users(2);
    const d = await makeDevice();
    const res = await api(a, "POST", "/api/push/subscribe", sub(d, "Phone"));
    expect(res.status).toBe(200);
    expect(res.body.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const list = await api(a, "GET", "/api/push/devices");
    expect(list.body.devices).toHaveLength(1);
    expect(list.body.devices[0]).toMatchObject({ id: res.body.id, label: "Phone", service: "fcm.googleapis.com" });
    expect(JSON.stringify(list.body)).not.toContain(d.endpoint);
    expect((await api(b, "DELETE", `/api/push/devices/${res.body.id}`)).status).toBe(404);
    expect((await api(a, "DELETE", `/api/push/devices/${res.body.id}`)).status).toBe(200);
    expect((await api(a, "GET", "/api/push/devices")).body.devices).toHaveLength(0);
  });

  it("rejects an overlong label and bad endpoints; the 10-device cap holds", async () => {
    const [a] = await users(1);
    const d = await makeDevice();
    expect((await api(a, "POST", "/api/push/subscribe", sub(d, "x".repeat(41)))).status).toBe(400);
    expect(
      (await api(a, "POST", "/api/push/subscribe", sub({ ...d, endpoint: "https://evil.example/x" }))).status,
    ).toBe(400);
    for (let i = 0; i < 12; i++)
      expect((await api(a, "POST", "/api/push/subscribe", sub(await makeDevice()))).status).toBe(200);
    expect((await api(a, "GET", "/api/push/devices")).body.devices.length).toBeLessThanOrEqual(10);
  });

  it("rejects fake keys, endpoints with credentials or a port", async () => {
    const [a] = await users(1);
    const d = await makeDevice();
    const bad = (over: object) => api(a, "POST", "/api/push/subscribe", { ...sub(d), ...over });
    expect((await bad({ keys: { p256dh: "x".repeat(87), auth: d.auth } })).status).toBe(400);
    expect((await bad({ keys: { p256dh: d.p256dh, auth: "AAAA" } })).status).toBe(400);
    expect((await bad({ endpoint: "https://user:pw@fcm.googleapis.com/x" })).status).toBe(400);
    expect((await bad({ endpoint: "https://fcm.googleapis.com:8443/x" })).status).toBe(400);
    expect((await bad({})).status).toBe(200);
  });

  it("re-subscribing the same device never evicts another and writes nothing the second time", async () => {
    const [a] = await users(1);
    const ds: Awaited<ReturnType<typeof makeDevice>>[] = [];
    for (let i = 0; i < 10; i++) {
      ds.push(await makeDevice());
      await insertDevice(a.userId!, ds[i], { label: "d" + i });
    }
    const again = await api(a, "POST", "/api/push/subscribe", sub(ds[0]));
    expect(again.status).toBe(200);
    expect((await api(a, "GET", "/api/push/devices")).body.devices).toHaveLength(10);
    await db.prepare("UPDATE push_subscriptions SET last_seen = 5 WHERE endpoint = ?1").bind(ds[0].endpoint).run();
    await api(a, "POST", "/api/push/subscribe", sub(ds[0]));
    const row = await db
      .prepare("SELECT last_seen AS s FROM push_subscriptions WHERE endpoint = ?1")
      .bind(ds[0].endpoint)
      .first<{ s: number }>();
    expect(row!.s).toBe(5);
  });

  it("subscribe is rate limited per person", async () => {
    const [a] = await users(1);
    let last = 200;
    for (let i = 0; i < 16; i++) last = (await api(a, "POST", "/api/push/subscribe", sub(await makeDevice()))).status;
    expect(last).toBe(429);
  });

  it("refresh bumps last_seen at most once a day, 404 for someone else's device", async () => {
    const [a, b] = await users(2);
    const d = await makeDevice();
    await insertDevice(a.userId!, d, { lastSeen: Date.now() - 2 * 86_400_000 });
    expect((await api(b, "POST", "/api/push/refresh", { endpoint: d.endpoint })).status).toBe(404);
    const first = await api(a, "POST", "/api/push/refresh", { endpoint: d.endpoint });
    expect(first.body.refreshed).toBe(true);
    const second = await api(a, "POST", "/api/push/refresh", { endpoint: d.endpoint });
    expect(second.body.refreshed).toBe(false);
    const row = await db
      .prepare("SELECT last_seen AS s FROM push_subscriptions WHERE endpoint = ?1")
      .bind(d.endpoint)
      .first<{ s: number }>();
    expect(Date.now() - row!.s).toBeLessThan(10_000);
  });

  it("prune deletes only devices unseen for 45 days", async () => {
    const [a] = await users(1);
    const old = await makeDevice();
    const fresh = await makeDevice();
    await insertDevice(a.userId!, old, { lastSeen: Date.now() - 46 * 86_400_000 });
    await insertDevice(a.userId!, fresh, { lastSeen: Date.now() - 40 * 86_400_000 });
    expect(await prunePush(testEnv)).toBeGreaterThanOrEqual(1);
    expect(
      await db.prepare("SELECT 1 FROM push_subscriptions WHERE endpoint = ?1").bind(old.endpoint).first(),
    ).toBeNull();
    expect(
      await db.prepare("SELECT 1 FROM push_subscriptions WHERE endpoint = ?1").bind(fresh.endpoint).first(),
    ).not.toBeNull();
  });
});
