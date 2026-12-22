import { frag, joinFrags, sql, type Frag } from "./sql";
import { cleanBanner } from "../shared/banner";
import { LOOK_MAX, storableLook } from "../shared/profileLook";
import {
  isBubbleStyle,
  isAccentColor,
  isDarkTheme,
  isLightTheme,
  isWallpaper,
  LIMITS,
  type Settings,
  type User,
} from "../shared/types";
import { loadMe, parseSettings, rateLimit, requireUser, type SessionUser } from "./auth";
import { authHashFor, fromB64Url, onlyKeys, parseWrapped, requireAuthKey } from "./authv2";
import { invalidateUserRooms, lobby, type Env } from "./env";
import { HttpError, json, readJson } from "./http";
import { int, object, optionalNullable, readBody, string, type Rule } from "./schema";
import { readUpload } from "./media";
import { routeSecurity, signOutOtherDevices } from "./security";
import { validDisplayName } from "./validate";

import {
  cleanHex,
  cleanLine,
  cleanMultiline,
  cleanStatus,
  isSingleEmoji,
  PROFILE_LIMITS,
  PROFILE_PATCHES_PER_HOUR,
} from "../shared/profile";

const FIFTEEN_MIN = 15 * 60 * 1000;

/** Self-service account settings for the signed-in user. */
export async function routeAccount(request: Request, env: Env, url: URL): Promise<Response> {
  const me = await requireUser(request, env);
  const p = url.pathname;
  const m = request.method;

  if (p === "/api/account" && m === "PATCH") return updateProfile(request, env, me);
  if (p === "/api/account/password" && m === "POST") return changePassword(request, env, me);
  if (p === "/api/account/avatar" && m === "PUT") return uploadAvatar(request, env, me);
  if (p === "/api/account/avatar" && m === "DELETE") return removeAvatar(env, me);
  const security = await routeSecurity(request, env, url);
  if (security) return security;

  throw new HttpError(404, "Not found.");
}

/** Tells everyone you chat with to refresh, so new names/pictures show up instantly. */
async function announceProfileChange(env: Env, userId: string): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT other.user_id FROM room_members me
       JOIN room_members other ON other.room_id = me.room_id
      WHERE me.user_id = ?1`,
  )
    .bind(userId)
    .all<{ user_id: string }>();
  await lobby(env).notify(
    results.map((r) => r.user_id),
    { type: "rooms-changed" },
  );
}

/** A value the handler validates itself (the settings patch). */
const anyValue: Rule<unknown> = { parse: (v) => v };
const hour = 60 * 60 * 1000;

/** Strict body: unknown fields are rejected; null clears an optional profile field. */
const profileBody = object({
  displayName: optionalNullable(string(LIMITS.displayNameMax * 4, { raw: true })),
  bio: optionalNullable(string(PROFILE_LIMITS.bioMax * 4, { raw: true })),
  statusText: optionalNullable(string(PROFILE_LIMITS.statusTextMax * 8, { raw: true })),
  statusEmoji: optionalNullable(string(64, { raw: true })),
  statusExpiresAt: optionalNullable(int(0, Number.MAX_SAFE_INTEGER)),
  pronouns: optionalNullable(string(PROFILE_LIMITS.pronounsMax * 4, { raw: true })),
  bannerColor: optionalNullable(string(40, { raw: true })),
  profileAccent: optionalNullable(string(16, { raw: true })),
  /** The look is an object; the server rebuilds it from allowlisted values and stores the canonical string. */
  profileLook: optionalNullable(anyValue),
  settings: optionalNullable(anyValue),
});

function bad(why: string): never {
  throw new HttpError(400, why);
}

async function updateProfile(request: Request, env: Env, me: User): Promise<Response> {
  const body = await readBody(request, profileBody, 8_000);
  const now = Date.now();
  const sets: Frag[] = [];
  const binds: unknown[] = [];
  let publicChange = false;
  let dndChanged = false;
  const touchesProfile = Object.keys(body).some((k) => k !== "settings");
  // Only profile edits count against the hourly cap (settings toggles ride the same endpoint).
  if (touchesProfile) await rateLimit(env, `profile:${me.id}`, PROFILE_PATCHES_PER_HOUR, hour);

  if (body.displayName !== undefined && body.displayName !== null) {
    sets.push(frag("display_name = ?"));
    binds.push(validDisplayName(cleanLine(body.displayName), me.username));
    publicChange = true;
  }
  if (body.bio !== undefined) {
    const bio = cleanMultiline(body.bio ?? "");
    if (bio.length > PROFILE_LIMITS.bioMax) bad(`Bio can be at most ${PROFILE_LIMITS.bioMax} characters.`);
    sets.push(frag("bio = ?"));
    binds.push(bio);
  }
  const statusTouched =
    body.statusText !== undefined || body.statusEmoji !== undefined || body.statusExpiresAt !== undefined;
  if (body.statusText !== undefined) {
    const statusText = cleanStatus(body.statusText ?? "");
    if ([...statusText].length > PROFILE_LIMITS.statusTextMax)
      bad(`Status can be at most ${PROFILE_LIMITS.statusTextMax} characters.`);
    sets.push(frag("status_text = ?"));
    binds.push(statusText);
    publicChange = true;
  }
  if (body.statusEmoji !== undefined) {
    const e = body.statusEmoji === null ? "" : body.statusEmoji.normalize("NFC").trim();
    if (e !== "" && !isSingleEmoji(e)) bad("Status emoji must be exactly one emoji.");
    sets.push(frag("status_emoji = ?"));
    binds.push(e === "" ? null : e);
    publicChange = true;
  }
  if (body.statusExpiresAt !== undefined) {
    const at = body.statusExpiresAt;
    if (at !== null && (at <= now || at > now + PROFILE_LIMITS.statusMaxMs))
      bad("Status expiry must be in the future and within 30 days.");
    sets.push(frag("status_expires_at = ?"));
    binds.push(at);
    publicChange = true;
  }
  if (!statusTouched) {
    // Opportunistic cleanup of an expired status, on a write that is happening anyway (never on reads).
    sets.push(
      frag(
        "status_text = CASE WHEN status_expires_at IS NOT NULL AND status_expires_at <= ? THEN '' ELSE status_text END",
      ),
      frag(
        "status_emoji = CASE WHEN status_expires_at IS NOT NULL AND status_expires_at <= ? THEN NULL ELSE status_emoji END",
      ),
      frag("status_expires_at = CASE WHEN status_expires_at <= ? THEN NULL ELSE status_expires_at END"),
    );
    binds.push(now, now, now);
  }
  if (body.pronouns !== undefined) {
    const p = body.pronouns === null ? "" : cleanLine(body.pronouns);
    if ([...p].length > PROFILE_LIMITS.pronounsMax)
      bad(`Pronouns can be at most ${PROFILE_LIMITS.pronounsMax} characters.`);
    sets.push(frag("pronouns = ?"));
    binds.push(p === "" ? null : p);
  }
  for (const [key, col] of [
    ["bannerColor", frag("banner_color = ?")],
    ["profileAccent", frag("profile_accent = ?")],
  ] as const) {
    const v = body[key];
    if (v === undefined) continue;
    const clean = v === null || v === "" ? null : key === "bannerColor" ? cleanBanner(v) : cleanHex(v);
    if (v !== null && v !== "" && !clean)
      bad(key === "bannerColor" ? "That banner is not allowed." : "Colors must be hex like #aabbcc.");
    sets.push(col);
    binds.push(clean);
  }
  if (body.profileLook !== undefined) {
    const stored = body.profileLook === null ? null : storableLook(body.profileLook);
    if (stored !== null && stored.length > LOOK_MAX) bad("That profile look is too long.");
    sets.push(frag("profile_look = ?"));
    binds.push(stored);
    publicChange = true;
  }
  if (body.settings !== undefined && body.settings !== null) {
    if (typeof body.settings !== "object" || Array.isArray(body.settings))
      throw new HttpError(400, "Invalid settings.");
    const current = (await loadMe(env, me.id)).settings;
    const patch = body.settings as Partial<Record<keyof Settings, unknown>>;
    const next: Settings = parseSettings(JSON.stringify({ ...current, ...patch }));
    const checks: [keyof Settings, (v: unknown) => boolean, string][] = [
      ["bubbleColor", isBubbleStyle, "Unknown bubble color."],
      ["accentColor", isAccentColor, "Unknown app color."],
      ["wallpaper", isWallpaper, "Unknown wallpaper."],
      ["lightTheme", isLightTheme, "Unknown light theme."],
      ["darkTheme", isDarkTheme, "Unknown dark theme."],
      ["noiseSuppression", (v) => v === "ai" || v === "standard" || v === "off", "Unknown noise suppression mode."],
    ];
    for (const [key, valid, message] of checks) {
      if (patch[key] !== undefined && !valid(patch[key])) throw new HttpError(400, message);
    }
    // "Last seen" privacy applies right away to your open app.
    const hidden = (x: Settings) => x.lastSeen === "nobody" || x.presence === "invisible";
    if (hidden(next) !== hidden(current)) await lobby(env).setHidden(me.id, hidden(next));
    if (next.presence !== current.presence) {
      publicChange = true;
      dndChanged = (next.presence === "dnd") !== (current.presence === "dnd");
    }
    // Your bubble color is visible to the people you chat with, so tell them to refresh.
    if (patch.bubbleColor !== undefined && patch.bubbleColor !== current.bubbleColor) publicChange = true;
    sets.push(frag("settings = ?"));
    binds.push(JSON.stringify(next));
  }

  if (sets.length) {
    binds.push(me.id);
    await env.DB.prepare(sql`UPDATE users SET ${joinFrags(sets)} WHERE id = ?`)
      .bind(...binds)
      .run();
    if (dndChanged) await invalidateUserRooms(env, me.id);
    if (publicChange) await announceProfileChange(env, me.id);
  }
  return json({ user: await loadMe(env, me.id) });
}

async function uploadAvatar(request: Request, env: Env, me: User): Promise<Response> {
  await rateLimit(env, `avatar:${me.id}`, 20, FIFTEEN_MIN);
  const { bytes, mime } = await readUpload(request, "image", LIMITS.avatarMaxBytes);
  const version = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO avatars (user_id, mime, data, updated_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(user_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`,
    ).bind(me.id, mime, bytes, version),
    env.DB.prepare("UPDATE users SET avatar_version = ?1 WHERE id = ?2").bind(version, me.id),
  ]);
  await announceProfileChange(env, me.id);
  return json({ user: await loadMe(env, me.id) });
}

async function removeAvatar(env: Env, me: User): Promise<Response> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM avatars WHERE user_id = ?1").bind(me.id),
    env.DB.prepare("UPDATE users SET avatar_version = NULL WHERE id = ?1").bind(me.id),
  ]);
  await announceProfileChange(env, me.id);
  return json({ user: await loadMe(env, me.id) });
}

async function changePassword(request: Request, env: Env, me: SessionUser): Promise<Response> {
  // Stops someone with a stolen session from brute-forcing the current password.
  await rateLimit(env, `password-change:${me.id}`, 5, FIFTEEN_MIN);

  const body = onlyKeys(await readJson<unknown>(request, 4_000), [
    "currentAuthKey",
    "newAuthKey",
    "newSalt",
    "wrapped",
  ]);
  await requireAuthKey(env, me.id, body.currentAuthKey);
  const newAuthKey = fromB64Url(body.newAuthKey, 32);
  const newSalt = fromB64Url(body.newSalt, 16);
  if (newAuthKey?.byteLength !== 32 || newSalt?.byteLength !== 16) throw new HttpError(400, "Invalid request.");
  if (body.newAuthKey === body.currentAuthKey) {
    throw new HttpError(400, "Your new password must be different from the current one.");
  }
  // Only `wrapped` changes; the identity keys and the recovery-wrapped copy stay as they are.
  const wrapped = parseWrapped(body.wrapped);

  const res = await env.DB.batch([
    env.DB.prepare("UPDATE users SET auth_hash = ?1, kdf_salt = ?2 WHERE id = ?3").bind(
      await authHashFor(env, newAuthKey),
      body.newSalt as string,
      me.id,
    ),
    env.DB.prepare("UPDATE user_keys SET wrapped = ?1, updated_at = ?2 WHERE user_id = ?3").bind(
      wrapped,
      Date.now(),
      me.id,
    ),
  ]);
  if (res[1].meta.changes !== 1) throw new HttpError(400, "Invalid request.");
  await signOutOtherDevices(env, me);
  return json({ ok: true });
}
