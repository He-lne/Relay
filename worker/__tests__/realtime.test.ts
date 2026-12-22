import { describe, expect, it, vi } from "vitest";
import type { Env } from "../env";
import { createRealtime, realtimeBase, voiceConfigured } from "../realtime";

const env = (extra: Partial<Env> = {}) => ({ REALTIME_APP_ID: "app1", REALTIME_APP_SECRET: "sec", ...extra }) as Env;
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("realtime client (mocked fetch)", () => {
  it("is configured only with both secrets", () => {
    expect(voiceConfigured(env())).toBe(true);
    expect(voiceConfigured(env({ REALTIME_APP_SECRET: undefined }))).toBe(false);
    expect(voiceConfigured({} as Env)).toBe(false);
  });

  it("calls the documented URLs and methods with the bearer secret", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init: init! });
      return ok({ sessionId: "abcdef123456" });
    });
    const rt = createRealtime(env(), f);
    expect(await rt.newSession()).toEqual({ sessionId: "abcdef123456" });
    await rt.tracks("abcdef123456", { tracks: [] });
    await rt.renegotiate("abcdef123456", { x: 1 });
    await rt.closeTracks("abcdef123456", { x: 1 });
    const base = "https://rtc.live.cloudflare.com/v1/apps/app1";
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual([
      `POST ${base}/sessions/new`,
      `POST ${base}/sessions/abcdef123456/tracks/new`,
      `PUT ${base}/sessions/abcdef123456/renegotiate`,
      `PUT ${base}/sessions/abcdef123456/tracks/close`,
    ]);
    for (const c of calls) expect((c.init.headers as Record<string, string>).Authorization).toBe("Bearer sec");
  });

  it("honours REALTIME_BASE only in test mode", () => {
    const e = { REALTIME_BASE: "https://sfu.test/v1/apps/x/" };
    expect(realtimeBase(env({ ...e, MODE: "test" }))).toBe("https://sfu.test/v1/apps/x");
    expect(realtimeBase(env({ ...e }))).toBe("https://rtc.live.cloudflare.com/v1/apps/app1");
    expect(realtimeBase(env({ ...e, MODE: "production" }))).toBe("https://rtc.live.cloudflare.com/v1/apps/app1");
  });

  it("maps failures to 400 / 502 / 504 and never logs SDP", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const sdp = "v=0 SECRET-SDP";
    const run = (f: (u: string) => Promise<Response>) =>
      createRealtime(env(), f as never).tracks("abcdef123456", { sdp });
    await expect(run(async () => ok({ error: "x" }, 400))).rejects.toMatchObject({ status: 400 });
    await expect(run(async () => ok({}, 500))).rejects.toMatchObject({ status: 502 });
    await expect(run(async () => ok({}, 401))).rejects.toMatchObject({ status: 502 });
    await expect(
      run(async () => {
        throw new TypeError("network");
      }),
    ).rejects.toMatchObject({ status: 502 });
    await expect(
      run(async () => {
        throw new DOMException("t", "TimeoutError");
      }),
    ).rejects.toMatchObject({ status: 504 });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("SECRET-SDP");
    warn.mockRestore();
  });

  it("rejects a malformed session id from upstream", async () => {
    const rt = createRealtime(env(), (async () => ok({ sessionId: "../x" })) as never);
    await expect(rt.newSession()).rejects.toMatchObject({ status: 502 });
  });
});

describe("forceClose", () => {
  it("PUTs tracks/close with force and only the mids", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const rt = createRealtime(env(), async (url: string, init?: RequestInit) => {
      calls.push({ url, init: init! });
      return ok({ tracks: [] });
    });
    await rt.forceClose("abcdef123456", ["1", "2"]);
    expect(calls[0].init.method).toBe("PUT");
    expect(calls[0].url).toMatch(/\/sessions\/abcdef123456\/tracks\/close$/);
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ tracks: [{ mid: "1" }, { mid: "2" }], force: true });
  });
});
