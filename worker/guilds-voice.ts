import { rateLimit, type SessionUser } from "./auth";
import type { Env } from "./env";
import { HttpError } from "./http";
import { bool, object, oneOf, optional, readBody, string, uuid, type Rule } from "./schema";
import { call, guildStub, ID, requireMember } from "./guilds-core";
import { createRealtime, SESSION_ID_RE, voiceConfigured } from "./realtime";
import { exceeded } from "./usage";

/**
 * Voice routes: /api/guilds/:id/voice/{join,leave,tracks,state,members/:uid}. The Worker authenticates and checks
 * membership before any Durable Object, creates SFU sessions and proxies SDP; the Guild decides who may be where.
 * Self mute/deafen are WebSocket messages, not routes (see guild.ts).
 */

const VOICE_RE = new RegExp(`^/api/guilds/${ID}/voice(/join|/leave|/tracks|/state|/members/${ID})$`);
const TOKEN_TTL_MS = 2 * 3_600_000;
const MAX_TRACKS = 20;
const MAX_SDP = 15_000;

const joinBody = object({ channelId: uuid });
const moderateBody = object({
  srvMuted: optional(bool()),
  srvDeafened: optional(bool()),
  moveTo: optional(uuid),
});
const anyValue: Rule<unknown> = { parse: (v) => v };
const tracksBody = object({
  op: oneOf(["new", "renegotiate", "close"] as const),
  channelId: uuid,
  sessionId: string(64, { pattern: SESSION_ID_RE }),
  token: string(200, { min: 1 }),
  body: anyValue,
});

const enc = new TextEncoder();
const b64url = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

async function hmacKey(env: Env, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    enc.encode(`relay-voice-v1|${env.REALTIME_APP_SECRET ?? ""}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}
const payload = (u: string, g: string, c: string, s: string, exp: number) => enc.encode(`${u}|${g}|${c}|${s}|${exp}`);

/** Token = "<exp>.<hmac>", bound to user, guild, channel and SFU session. Lets /tracks skip a Durable Object call. */
async function signToken(env: Env, u: string, g: string, c: string, s: string, exp: number): Promise<string> {
  return `${exp}.${b64url(await crypto.subtle.sign("HMAC", await hmacKey(env, "sign"), payload(u, g, c, s, exp)))}`;
}
async function verifyToken(env: Env, token: string, u: string, g: string, c: string, s: string): Promise<boolean> {
  const [expText, mac] = token.split(".");
  const exp = Number(expText);
  if (!mac || !Number.isSafeInteger(exp) || exp < Date.now()) return false;
  let raw: Uint8Array;
  try {
    raw = Uint8Array.from(atob(mac.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
  } catch {
    return false; // not base64: a bad token, not a server error
  }
  return crypto.subtle.verify("HMAC", await hmacKey(env, "verify"), raw, payload(u, g, c, s, exp)).catch(() => false);
}

/** Per-isolate limiter for calls that do not reach the Guild (push, renegotiate, close): 60 per 5 minutes per person. */
const hits = new Map<string, number[]>();
function tracksLimit(userId: string): void {
  const now = Date.now();
  const list = (hits.get(userId) ?? []).filter((t) => now - t < 5 * 60_000);
  if (list.length >= 60) throw new HttpError(429, "Too many voice requests. Please wait a moment.");
  list.push(now);
  hits.set(userId, list);
  if (hits.size > 2000) hits.clear();
}

const bad = (why: string): never => {
  throw new HttpError(400, `Invalid voice request: ${why}.`);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NAME_RE = /^[\w .:+-]{1,64}$/;
const MID_RE = /^[\w-]{1,16}$/;

function description(v: unknown, type: "offer" | "answer"): { type: string; sdp: string } {
  if (!isObj(v) || v.type !== type || typeof v.sdp !== "string" || v.sdp.length > MAX_SDP || !v.sdp)
    return bad("sessionDescription");
  return { type, sdp: v.sdp };
}

/** Rebuilds the upstream body from whitelisted fields only; returns the remote session ids it would pull. */
function buildNew(b: unknown, ownSession: string) {
  if (!isObj(b) || !Array.isArray(b.tracks) || !b.tracks.length || b.tracks.length > MAX_TRACKS) return bad("tracks");
  const tracks: Record<string, unknown>[] = [];
  const pulls: string[] = [];
  let local = false;
  for (const t of b.tracks) {
    if (!isObj(t) || typeof t.trackName !== "string" || !NAME_RE.test(t.trackName)) return bad("track");
    if (t.location === "local") {
      if (typeof t.mid !== "string" || !MID_RE.test(t.mid)) return bad("mid");
      local = true;
      tracks.push({ location: "local", mid: t.mid, trackName: t.trackName });
    } else if (t.location === "remote") {
      if (typeof t.sessionId !== "string" || !SESSION_ID_RE.test(t.sessionId)) return bad("sessionId");
      if (t.sessionId === ownSession || pulls.includes(t.sessionId)) return bad("track");
      pulls.push(t.sessionId);
      tracks.push({ location: "remote", sessionId: t.sessionId, trackName: t.trackName });
    } else return bad("location");
  }
  const out: Record<string, unknown> = { tracks };
  if (local || b.sessionDescription !== undefined) out.sessionDescription = description(b.sessionDescription, "offer");
  return { out, pulls };
}

function buildClose(b: unknown): Record<string, unknown> {
  if (!isObj(b) || !Array.isArray(b.tracks) || !b.tracks.length || b.tracks.length > MAX_TRACKS) return bad("tracks");
  const tracks = b.tracks.map((t) => {
    if (!isObj(t) || typeof t.mid !== "string" || !MID_RE.test(t.mid)) return bad("mid");
    return { mid: t.mid };
  });
  const out: Record<string, unknown> = { tracks };
  if (b.sessionDescription !== undefined) out.sessionDescription = description(b.sessionDescription, "offer");
  if (b.force !== undefined) {
    if (typeof b.force !== "boolean") return bad("force");
    out.force = b.force;
  }
  return out;
}

export async function routeVoice(request: Request, env: Env, url: URL, me: SessionUser): Promise<Response | null> {
  const match = url.pathname.match(VOICE_RE);
  if (!match) return null;
  const [, guildId, sub, target] = match;
  const m = request.method;
  await requireMember(env, guildId, me.id);
  const stub = guildStub(env, guildId);
  const jsonOut = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });

  if (sub === "/state" && m === "GET") return jsonOut(await call(() => stub.voiceState(me.id)));

  if (sub === "/leave" && m === "POST") {
    await call(() => stub.voiceLeave(me.id));
    return jsonOut({ ok: true });
  }

  if (sub.startsWith("/members/") && m === "PATCH") {
    const b = await readBody(request, moderateBody);
    const set = Object.keys(b).length;
    if (!set || (b.moveTo !== undefined && set > 1))
      throw new HttpError(400, "Send either moveTo or mute/deafen flags.");
    return jsonOut(await call(() => stub.voiceModerate(me.id, target, b)));
  }

  if (sub === "/join" && m === "POST") {
    const b = await readBody(request, joinBody);
    if (!voiceConfigured(env)) throw new HttpError(503, "Voice is not set up on this server");
    await rateLimit(env, `voice-join:${me.id}`, 20, 15 * 60_000);
    if ((await exceeded(env)).voice)
      throw new HttpError(429, "Voice is paused to stay inside the free plan. Try again later.");
    const { sessionId } = await createRealtime(env).newSession();
    const res = await call(() => stub.voiceJoin(me.id, b.channelId, sessionId));
    const expiresAt = Date.now() + TOKEN_TTL_MS;
    const token = await signToken(env, me.id, guildId, b.channelId, sessionId, expiresAt);
    return jsonOut({ sessionId, token, expiresAt, ...res }, 200);
  }

  if (sub === "/tracks" && m === "POST") {
    if (!voiceConfigured(env)) throw new HttpError(503, "Voice is not set up on this server");
    const b = await readBody(request, tracksBody, 20_000);
    if (!(await verifyToken(env, b.token, me.id, guildId, b.channelId, b.sessionId)))
      throw new HttpError(403, "Your voice session has ended. Rejoin the channel.");
    tracksLimit(me.id);
    const rt = createRealtime(env);
    let text: string;
    if (b.op === "new") {
      const { out, pulls } = buildNew(b.body, b.sessionId);
      if (pulls.length) await call(() => stub.voiceCheckPull(me.id, b.channelId, b.sessionId, pulls));
      text = await rt.tracks(b.sessionId, out);
    } else if (b.op === "renegotiate") {
      if (!isObj(b.body)) return bad("body");
      text = await rt.renegotiate(b.sessionId, {
        sessionDescription: description(b.body.sessionDescription, "answer"),
      });
    } else {
      text = await rt.closeTracks(b.sessionId, buildClose(b.body));
    }
    // The SFU answer is passed through unparsed (a few kB of SDP; parsing it would only cost CPU).
    return new Response(text, {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  return null;
}
