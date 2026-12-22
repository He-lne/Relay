import type { MemberUser } from "../../../shared/types/guilds";

/**
 * Trust on first use for other people's identity keys. A key is pinned the first time we see it; if the server later
 * lists a different one, nothing is sealed to it until the person accepts the change (compare safety numbers first).
 * Pins live on this device only.
 */
const KEY = "relay.pinnedKeys";

type Pinned = { x25519: string; ed25519: string };

export class KeyChangedError extends Error {
  constructor(public userId: string) {
    super("A member's security key changed.");
  }
}

function read(): Record<string, Pinned> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, Pinned>) : {};
  } catch {
    return {};
  }
}

const write = (all: Record<string, Pinned>) => localStorage.setItem(KEY, JSON.stringify(all));

/** Returns the person's keys when they are safe to use, pinning them on first sight. Throws KeyChangedError otherwise. */
export function trust(user: MemberUser): Pinned {
  if (!user.x25519 || !user.ed25519) throw new Error("This member has no encryption keys yet.");
  const all = read();
  const known = all[user.id];
  if (!known) {
    all[user.id] = { x25519: user.x25519, ed25519: user.ed25519 };
    write(all);
    return all[user.id];
  }
  if (known.x25519 !== user.x25519 || known.ed25519 !== user.ed25519) throw new KeyChangedError(user.id);
  return known;
}

/** The person accepted the new key (after comparing safety numbers). */
export function acceptChange(user: MemberUser): void {
  if (!user.x25519 || !user.ed25519) return;
  const all = read();
  all[user.id] = { x25519: user.x25519, ed25519: user.ed25519 };
  write(all);
}

export const isPinned = (userId: string): boolean => userId in read();
