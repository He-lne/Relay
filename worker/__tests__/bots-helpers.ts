import { SELF } from "cloudflare:test";
import { expect } from "vitest";
import { P } from "../../shared/permissions";
import { api, db } from "./helpers";
import { addToGuild, base, inGuild, makeGuild, openSocket, registerMember, reset, roleFor } from "./guild-mod-helpers";
import type { Member, TestGuild } from "./guild-mod-helpers";

export { addToGuild, base, inGuild, openSocket, registerMember, reset, roleFor };
export type { Member, TestGuild };

const ORIGIN = "https://relay.test";

/** owner + a webhook/bot manager + two plain members in one guild. */
export async function setup() {
  const [owner, boss, bob, carol] = await Promise.all(["owner", "bossy", "bobby", "carol"].map(registerMember));
  const g = await makeGuild(owner);
  for (const m of [boss, bob, carol]) await addToGuild(owner, m, g);
  await roleFor(owner, g, boss, "Integrators", P.view | P.send | P.manageWebhooks | P.manageChannels);
  return { owner, boss, bob, carol, g };
}

export const allowPlain = (m: Member, g: TestGuild, on = true, channelId = g.channelId) =>
  api(m, "PATCH", `${base(g)}/channels/${channelId}`, { allowPlain: on });

let hookIp = 0;
const ipFor = () => `203.0.113.${(++hookIp % 250) + 1}`;

/** A server calling a webhook URL: no cookie, no Origin, its own IP. */
export async function callHook(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await SELF.fetch(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ipFor(), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

export async function makeHook(m: Member, g: TestGuild, name = "Deploys", channelId = g.channelId) {
  const res = await api(m, "POST", `${base(g)}/webhooks`, { channelId, name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.webhook.id as string, token: res.body.token as string, path: res.body.path as string };
}

export async function makeBot(m: Member, g: TestGuild, name = "Dicey", scopes: string[] = ["commands", "post"]) {
  const res = await api(m, "POST", `${base(g)}/bots`, { name, scopes });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.bot.id as string, token: res.body.token as string };
}

/** A bot calling its REST API (or opening the gateway) with its token. */
export async function botCall(
  token: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await SELF.fetch(`${ORIGIN}${path}`, {
    method,
    headers: {
      Authorization: token,
      "CF-Connecting-IP": ipFor(),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

/** Opens a bot's gateway socket and collects what it receives. */
export async function connectBot(token: string, extra: Record<string, string> = {}) {
  const res = await SELF.fetch(`${ORIGIN}/api/bots/gateway`, {
    headers: { Upgrade: "websocket", Authorization: token, "CF-Connecting-IP": ipFor(), ...extra },
  });
  const ws = res.webSocket;
  const frames: any[] = [];
  let closed: { code: number } | null = null;
  if (ws) {
    ws.accept();
    ws.addEventListener("message", (e) =>
      frames.push(typeof e.data === "string" && e.data !== "pong" ? JSON.parse(e.data) : e.data),
    );
    ws.addEventListener("close", (e) => (closed = { code: e.code }));
  }
  return { status: res.status, ws, frames, closed: () => closed };
}

/** A member's guild socket collecting frames. */
export async function connectMember(m: Member, g: TestGuild) {
  const ws = (await openSocket(m, g.guildId)).webSocket!;
  ws.accept();
  const frames: any[] = [];
  ws.addEventListener("message", (e) => frames.push(JSON.parse(e.data as string)));
  return { ws, frames };
}

export const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(pred: () => boolean, ms = 2000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (pred()) return true;
    await settle(15);
  }
  return pred();
}

export const todayKey = () => new Date().toISOString().slice(0, 10);
export { db };
