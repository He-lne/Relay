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

/**
 * Size policy (R1). Never truncate silently on write:
 *  - The whole stored string (sealed or not, UTF-8 bytes) is at most MAX_BLOB_BYTES.
 *  - A readable (plain v1) blob has at most MAX_PER_SCOPE_IDS ids in each of userServer and userChannel.
 * The server answers 413 {error, code: "blob_too_large"} for either; the client checks checkBlobLimits before PUT
 * and must not retry a 413. parseBlob still caps ids as a read-time safety net for older blobs (the PUT is refused
 * first, so what the user just saved is never silently cut).
 * Budget: 64 ids x ~150 B per map is ~10 KB each, so both maps full cannot fit in 16 KB: the byte cap is the
 * binding limit, the id cap bounds parse cost. Keep per-id values compact (omit defaults, absolute timestamps).
 * Tombstones: not supported by this blob format (v1, last-writer-wins per key). Store "un-mute" as an overwritten
 * value (e.g. muteUntil = 0) instead of deleting the key, otherwise a 409 merge can resurrect the old mute.
 */
export const MAX_BLOB_BYTES = 16 * 1024;
export const MAX_PER_SCOPE_IDS = 64;
const MAX_OVERRIDE_IDS = MAX_PER_SCOPE_IDS;

export type BlobLimitProblem = "bytes" | "ids";

/** UTF-8 size of the stored text. */
export const blobBytes = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Pure pre-check for client and server. Bytes apply to any text; ids only when the text is a readable v1
 * document (a sealed blob cannot be inspected, so only its size is checked).
 */
export function checkBlobLimits(text: string): { ok: true } | { ok: false; problem: BlobLimitProblem } {
  if (blobBytes(text) > MAX_BLOB_BYTES) return { ok: false, problem: "bytes" };
  if (text.charCodeAt(0) === 123) {
    try {
      const raw = JSON.parse(text) as Record<string, unknown>;
      if (raw && typeof raw === "object" && raw.v === 1) {
        for (const k of ["userServer", "userChannel"] as const) {
          const m = raw[k];
          if (m && typeof m === "object" && !Array.isArray(m) && Object.keys(m).length > MAX_PER_SCOPE_IDS)
            return { ok: false, problem: "ids" };
        }
      }
    } catch {
      /* not JSON: opaque text, size already checked */
    }
  }
  return { ok: true };
}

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
