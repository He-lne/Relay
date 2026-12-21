import { getDef } from "./registry";
import { checkValue } from "./engine";
import type { Values } from "./types";

/** The plain document stored per user (Phase 1/7 seals it with the account key before upload). */
export interface UserBlob {
  v: 1;
  /** Account-wide values. */
  user: Values;
  /** Per-server and per-channel overrides, keyed by id. */
  userServer: Record<string, Values>;
  userChannel: Record<string, Values>;
}

/** Server limit for the stored string (sealed or not). */
export const MAX_BLOB_BYTES = 16 * 1024;
const MAX_OVERRIDE_IDS = 64;

export const emptyBlob = (): UserBlob => ({ v: 1, user: {}, userServer: {}, userChannel: {} });

function cleanValues(raw: unknown, scope: "user" | "userServer" | "userChannel"): Values {
  const out: Values = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, v] of Object.entries(raw)) {
    const def = getDef(key);
    if (!def || !def.sync || !def.scopes.includes(scope)) continue;
    const checked = checkValue(def, v, true);
    if (checked.ok) out[key] = checked.value;
  }
  return out;
}

function cleanMap(raw: unknown, scope: "userServer" | "userChannel"): Record<string, Values> {
  const out: Record<string, Values> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, values] of Object.entries(raw).slice(0, MAX_OVERRIDE_IDS)) {
    if (!/^[0-9a-f-]{8,64}$/.test(id)) continue;
    const clean = cleanValues(values, scope);
    if (Object.keys(clean).length) out[id] = clean;
  }
  return out;
}

/** Parses stored text into a blob, dropping anything the registry does not know (never throws). */
export function parseBlob(text: string | null | undefined): UserBlob {
  if (!text) return emptyBlob();
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || raw.v !== 1) return emptyBlob();
    return {
      v: 1,
      user: cleanValues(raw.user, "user"),
      userServer: cleanMap(raw.userServer, "userServer"),
      userChannel: cleanMap(raw.userChannel, "userChannel"),
    };
  } catch {
    return emptyBlob();
  }
}

export const serializeBlob = (b: UserBlob): string => JSON.stringify(b);

export const blobBytes = (s: string) => new TextEncoder().encode(s).length;
