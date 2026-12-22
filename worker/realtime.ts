import type { Env } from "./env";
import { HttpError } from "./http";

/**
 * Thin client for the Cloudflare Realtime (SFU) HTTP API. Media never passes through here: the browser talks to the
 * SFU directly; the Worker only creates sessions and forwards SDP so the app secret stays server-side.
 *
 * UNVERIFIED against the real service (no Cloudflare login here, see docs/BLOCKED.md). Written from memory of the docs:
 *   POST {base}/sessions/new                      -> { sessionId }
 *   POST {base}/sessions/{id}/tracks/new          push (local) and pull (remote) tracks, body has sessionDescription + tracks
 *   PUT  {base}/sessions/{id}/renegotiate         body { sessionDescription: { type: "answer", sdp } }
 *   PUT  {base}/sessions/{id}/tracks/close        body { tracks: [{ mid }], sessionDescription?, force? }
 * Phase 6 adds no new endpoints: video and screenshare use the same tracks/new, renegotiate and tracks/close calls
 * (more tracks per call, larger SDP). No per-track bitrate or ingress cap API is known, so the egress meter trusts
 * declared rates plus viewer anomaly reports (see guild-voice.ts, docs/BLOCKED.md).
 * If a method is wrong the first real deploy answers 405/404 and surfaces as 502 "voice server" errors.
 * Never log SDP or response bodies.
 */

const DEFAULT_BASE = "https://rtc.live.cloudflare.com/v1/apps";
const TIMEOUT_MS = 5000;

export const voiceConfigured = (env: Env): boolean => !!(env.REALTIME_APP_ID && env.REALTIME_APP_SECRET);

/** REALTIME_BASE is honoured only when MODE === "test"; production always talks to Cloudflare. */
export function realtimeBase(env: Env): string {
  if (env.MODE === "test" && env.REALTIME_BASE) return env.REALTIME_BASE.replace(/\/+$/, "");
  return `${DEFAULT_BASE}/${encodeURIComponent(env.REALTIME_APP_ID ?? "")}`;
}

export const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export function createRealtime(env: Env, fetchImpl: Fetch = (i, init) => fetch(i, init)) {
  const base = realtimeBase(env);

  async function call(method: "POST" | "PUT", path: string, body?: unknown): Promise<string> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${env.REALTIME_APP_SECRET ?? ""}`,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      console.warn("realtime fetch failed", timeout ? "timeout" : "network");
      throw new HttpError(timeout ? 504 : 502, "The voice server is not responding. Try again.");
    }
    const text = await res.text();
    if (res.status >= 500 || res.status === 401 || res.status === 403 || res.status === 404 || res.status === 405) {
      console.warn("realtime upstream status", res.status);
      throw new HttpError(502, "The voice server is not responding. Try again.");
    }
    if (!res.ok) throw new HttpError(400, "The voice server rejected that request.");
    return text;
  }

  return {
    async newSession(): Promise<{ sessionId: string }> {
      const text = await call("POST", "/sessions/new");
      let id: unknown;
      try {
        id = (JSON.parse(text) as { sessionId?: unknown }).sessionId;
      } catch {
        id = undefined;
      }
      if (typeof id !== "string" || !SESSION_ID_RE.test(id))
        throw new HttpError(502, "The voice server is not responding. Try again.");
      return { sessionId: id };
    },
    /** Push or pull tracks. The response body is returned unparsed (the Worker passes it straight on). */
    tracks: (sessionId: string, body: unknown) => call("POST", `/sessions/${sessionId}/tracks/new`, body),
    renegotiate: (sessionId: string, body: unknown) => call("PUT", `/sessions/${sessionId}/renegotiate`, body),
    closeTracks: (sessionId: string, body: unknown) => call("PUT", `/sessions/${sessionId}/tracks/close`, body),
    /**
     * Server-initiated close of a viewer's pulled tracks by mid, without a client renegotiation (`force: true`).
     * Used when the meter forces video off, a stream is withdrawn or a viewer's seat ends. UNVERIFIED: that the real
     * API honours `force` for pulled tracks and closes them without an SDP exchange (docs/BLOCKED.md).
     */
    forceClose: (sessionId: string, mids: string[]) =>
      call("PUT", `/sessions/${sessionId}/tracks/close`, { tracks: mids.map((mid) => ({ mid })), force: true }),
  };
}
