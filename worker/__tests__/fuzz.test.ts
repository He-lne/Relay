import { describe, expect, it } from "vitest";
import { acceptedDm, api, newClient, register, type Client } from "./helpers";

/**
 * Hits every HTTP route with hostile input (SQL metacharacters, oversize bodies, unknown fields, wrong types,
 * malformed JSON). The only acceptable answers are 2xx/3xx/4xx: a 5xx means something unexpected blew up.
 * Keep ROUTES in step with the router (a new route belongs here too).
 */
const ROUTES: [method: string, path: string][] = [
  ["POST", "/api/auth/register"],
  ["POST", "/api/auth/login"],
  ["POST", "/api/auth/2fa"],
  ["POST", "/api/auth/logout"],
  ["GET", "/api/me"],
  ["GET", "/api/guilds"],
  ["POST", "/api/guilds"],
  ["POST", "/api/guilds/:id/members"],
  ["GET", "/api/guilds/:id/channels"],
  ["POST", "/api/guilds/:id/channels/:id/messages"],
  ["GET", "/api/guilds/:id/channels/:id/messages"],
  ["POST", "/api/guilds/:id/roles"],
  ["GET", "/api/guilds/:id/structure"],
  ["GET", "/api/guilds/:id/members"],
  ["PATCH", "/api/guilds/:id/members/:id/nickname"],
  ["POST", "/api/guilds/:id/invites"],
  ["GET", "/api/guilds/:id/invites"],
  ["DELETE", "/api/guilds/:id/invites/:code"],
  ["POST", "/api/guilds/:id/invites/revoke-all"],
  ["PUT", "/api/guilds/:id/invites/pause"],
  ["PUT", "/api/guilds/:id/automod"],
  ["PATCH", "/api/guilds/:id/settings"],
  ["GET", "/api/guilds/:id/webhooks"],
  ["POST", "/api/guilds/:id/webhooks"],
  ["POST", "/api/guilds/:id/webhooks/:id/rotate"],
  ["DELETE", "/api/guilds/:id/webhooks/:id"],
  ["GET", "/api/guilds/:id/bots"],
  ["POST", "/api/guilds/:id/bots"],
  ["POST", "/api/guilds/:id/bots/:id/rotate"],
  ["DELETE", "/api/guilds/:id/bots/:id"],
  ["POST", "/api/hooks/:id/:id/:code"],
  ["PUT", "/api/bots/commands"],
  ["POST", "/api/bots/messages"],
  ["POST", "/api/bots/interactions/:id/response"],
  ["GET", "/api/bots/gateway"],
  ["POST", "/api/guilds/:id/bans"],
  ["GET", "/api/guilds/:id/bans"],
  ["DELETE", "/api/guilds/:id/bans/:id"],
  ["DELETE", "/api/guilds/:id/members/:id"],
  ["GET", "/api/guilds/:id/audit"],
  ["POST", "/api/guilds/:id/members/:id/timeout"],
  ["DELETE", "/api/guilds/:id/members/:id/timeout"],
  ["POST", "/api/guilds/:id/channels/:id/messages/bulk-delete"],
  ["POST", "/api/guilds/:id/channels/:id/messages/1/report"],
  ["POST", "/api/guilds/:id/channels/:id/keys/reject"],
  ["GET", "/api/guilds/:id/reports"],
  ["POST", "/api/guilds/:id/reports/1"],
  ["POST", "/api/guilds/:id/channels/:id/rotate"],
  ["POST", "/api/guilds/:id/channels/:id/keys"],
  ["PUT", "/api/guilds/:id/channels/:id/overrides"],
  ["GET", "/api/guilds/invite/:code"],
  ["POST", "/api/guilds/invite/:code/join"],
  ["POST", "/api/guilds/:id/channels/:id/read"],
  ["GET", "/api/guilds/:id/channels/:id/pins"],
  ["POST", "/api/guilds/:id/channels/:id/pins/:id"],
  ["DELETE", "/api/guilds/:id/channels/:id/pins/:id"],
  ["PATCH", "/api/guilds/:id/channels/:id"],
  ["POST", "/api/guilds/:id/voice/join"],
  ["POST", "/api/guilds/:id/voice/leave"],
  ["POST", "/api/guilds/:id/voice/tracks"],
  ["GET", "/api/guilds/:id/voice/state"],
  ["PATCH", "/api/guilds/:id/voice/members/:id"],
  ["POST", "/api/guilds/:id/media"],
  ["PUT", "/api/guilds/:id/media/:id/0"],
  ["POST", "/api/guilds/:id/media/:id/complete"],
  ["GET", "/api/guilds/:id/media/:id/0"],
  ["GET", "/api/account/export"],
  ["PATCH", "/api/account"],
  ["POST", "/api/account/password"],
  ["PUT", "/api/account/avatar"],
  ["DELETE", "/api/account/avatar"],
  ["GET", "/api/account/security"],
  ["PATCH", "/api/account/security"],
  ["DELETE", "/api/account/sessions"],
  ["DELETE", "/api/account/sessions/:hex"],
  ["POST", "/api/account/2fa/setup"],
  ["POST", "/api/account/2fa/enable"],
  ["POST", "/api/account/2fa/disable"],
  ["POST", "/api/account/2fa/recovery"],
  ["GET", "/api/site"],
  ["GET", "/api/settings"],
  ["PUT", "/api/settings"],
  ["GET", "/api/settings/app"],
  ["PUT", "/api/settings/app"],
  ["GET", "/api/push/key"],
  ["POST", "/api/push/subscribe"],
  ["POST", "/api/push/unsubscribe"],
  ["GET", "/api/link-preview"],
  ["GET", "/api/calls/ice"],
  ["GET", "/api/users/search"],
  ["GET", "/api/search"],
  ["POST", "/api/reports"],
  ["GET", "/api/blocks"],
  ["POST", "/api/users/:id/block"],
  ["POST", "/api/users/:id/unblock"],
  ["GET", "/api/users/:id"],
  ["GET", "/api/users/:id/profile"],
  ["GET", "/api/users/:id/avatar"],
  ["GET", "/api/rooms"],
  ["POST", "/api/rooms/dm"],
  ["POST", "/api/groups"],
  ["POST", "/api/rooms/saved"],
  ["DELETE", "/api/rooms/:room"],
  ["PATCH", "/api/rooms/:room"],
  ["PATCH", "/api/rooms/:room/prefs"],
  ["GET", "/api/rooms/:room/bans"],
  ["DELETE", "/api/rooms/:room/bans/:id"],
  ["GET", "/api/rooms/:room/avatar"],
  ["PUT", "/api/rooms/:room/avatar"],
  ["GET", "/api/rooms/:room/invite"],
  ["POST", "/api/rooms/:room/invite"],
  ["DELETE", "/api/rooms/:room/invite"],
  ["GET", "/api/invite/:code"],
  ["POST", "/api/invite/:code"],
  ["POST", "/api/rooms/:room/secret"],
  ["POST", "/api/rooms/:room/secret/accept"],
  ["POST", "/api/rooms/:room/accept"],
  ["POST", "/api/rooms/:room/decline"],
  ["POST", "/api/rooms/:room/members"],
  ["PATCH", "/api/rooms/:room/members/:id"],
  ["DELETE", "/api/rooms/:room/members/:id"],
  ["GET", "/api/rooms/:room/pinned"],
  ["GET", "/api/rooms/:room/starred"],
  ["POST", "/api/rooms/:room/messages/:id/star"],
  ["DELETE", "/api/rooms/:room/messages/:id/star"],
  ["POST", "/api/rooms/:room/forward"],
  ["GET", "/api/rooms/:room/messages"],
  ["POST", "/api/rooms/:room/media"],
  ["GET", "/api/rooms/:room/messages/:id/media"],
  ["GET", "/api/rooms/:room/search"],
  ["GET", "/api/rooms/:room/gallery"],
  ["GET", "/api/admin/site"],
  ["PUT", "/api/admin/site"],
  ["GET", "/api/admin/rooms"],
  ["GET", "/api/admin/rooms/:room/messages"],
  ["DELETE", "/api/admin/rooms/:room"],
  ["GET", "/api/admin/rooms/:room/export"],
  ["GET", "/api/admin/stats"],
  ["GET", "/api/admin/users"],
  ["POST", "/api/admin/users"],
  ["GET", "/api/admin/audit"],
  ["GET", "/api/admin/reports"],
  ["PATCH", "/api/admin/reports/:id"],
  ["PATCH", "/api/admin/users/:id"],
  ["DELETE", "/api/admin/users/:id"],
  ["DELETE", "/api/admin/users/:id/sessions"],
  ["GET", "/api/definitely/not/a/route"],
];

const SQLI = [
  "'",
  "' OR 1=1 --",
  '"; DROP TABLE users; --',
  "%' ESCAPE '\\",
  "1; SELECT * FROM sqlite_master",
  "\\",
  "%00",
  "${7*7}",
];
const QUERY = [
  "q",
  "tab",
  "status",
  "before",
  "after",
  "around",
  "limit",
  "url",
  "from",
  "to",
  "cursor",
  "type",
  "code",
];
const BODIES: unknown[] = [
  {},
  [],
  null,
  "text",
  12,
  { __proto__: { admin: true }, constructor: { prototype: { x: 1 } }, unknownField: "x" },
  { name: "x".repeat(5_000), username: "y".repeat(5_000), text: "z".repeat(5_000) },
  { deep: JSON.parse(`${'{"a":'.repeat(60)}1${"}".repeat(60)}`) },
  Object.fromEntries(
    [
      "name",
      "username",
      "displayName",
      "body",
      "role",
      "status",
      "reason",
      "blob",
      "version",
      "set",
      "userIds",
      "memberIds",
      "userId",
      "roomId",
      "messageId",
      "pinned",
      "archived",
      "mutedUntil",
      "disappearMs",
      "slowModeMs",
      "adminsOnly",
      "authKey",
      "endpoint",
      "keys",
      "q",
    ].map((k, i) => [k, [SQLI[i % SQLI.length], i, null, true, [SQLI[0]], { a: SQLI[1] }][i % 6]]),
  ),
];

async function fire(client: Client, method: string, path: string, body?: unknown, raw?: string) {
  const headers: Record<string, string> = {};
  if (raw !== undefined) headers["Content-Type"] = "application/json";
  const res = await api(
    client,
    method,
    path,
    raw !== undefined ? (new TextEncoder().encode(raw) as unknown as undefined) : body,
    headers,
  );
  return res.status;
}

const seen = new Set<number>();

async function sweep(client: Client, ids: Record<string, string>, label: string) {
  const bad: string[] = [];
  const check = (status: number, what: string) => {
    seen.add(status);
    if (status >= 500) bad.push(`${status} ${label} ${what}`);
  };
  for (const [method, template] of ROUTES) {
    // /api/account DELETE and logout would end the session mid-sweep, so they are not in ROUTES.
    const fill = (s: string, hostile?: string) =>
      template
        .replace(":room", hostile ?? ids.room)
        .replace(":code", hostile ?? "abcdefghijkl")
        .replace(":hex", hostile ?? "0123456789abcdef")
        .replaceAll(":id", hostile ?? ids.user) + s;
    // 1. hostile path segments
    for (const h of SQLI)
      check(await fire(client, method, fill("", encodeURIComponent(h))), `${method} ${template} path ${h}`);
    // 2. hostile query strings
    for (const key of QUERY) {
      const qs = `?${key}=${encodeURIComponent(SQLI[2])}&${QUERY[0]}=${encodeURIComponent(SQLI[1])}`;
      check(await fire(client, method, fill(qs)), `${method} ${template} query ${key}`);
    }
    // 3. hostile and oversize bodies (only meaningful for methods that carry one)
    if (method !== "GET") {
      for (const body of BODIES)
        check(
          await fire(client, method, fill(""), body),
          `${method} ${template} body ${JSON.stringify(body)?.slice(0, 50)}`,
        );
      check(await fire(client, method, fill(""), undefined, "{bad json"), `${method} ${template} malformed JSON`);
      check(
        await fire(client, method, fill(""), undefined, JSON.stringify({ blob: "x".repeat(1_500_000) })),
        `${method} ${template} oversize`,
      );
    }
  }
  return bad;
}

describe("route fuzzing: hostile input never causes a 5xx", () => {
  it("as a signed-in member with a real chat", async () => {
    const a = await register("fuzzer_a");
    const b = await register("fuzzer_b");
    const room = await acceptedDm(a, b);
    expect(await sweep(a, { room, user: b.userId! }, "member")).toEqual([]);
    // Proves the hostile input really reached validation (not just a wall of 404s).
    for (const status of [400, 404, 413]) expect(seen.has(status), `saw a ${status}`).toBe(true);
  }, 120_000);

  it("as a signed-out visitor", async () => {
    const visitor = newClient();
    const room = "00000000-0000-4000-8000-000000000000";
    expect(await sweep(visitor, { room, user: room }, "visitor")).toEqual([]);
  }, 120_000);
});
