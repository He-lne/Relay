import { api } from "./api";
import { loadIdentity } from "./identity";

/** The safety number between you and a contact (null if this device has no identity keys). */
export async function loadSafetyNumber(username: string): Promise<string | null> {
  const [theirs, mine] = await Promise.all([api.keys(username), loadIdentity()]);
  if (!mine) return null;
  const { safetyNumber } = await import("../../shared/crypto/keys");
  return safetyNumber(
    { x25519: mine.identity.x25519Public, ed25519: mine.identity.ed25519Public },
    { x25519: theirs.x25519, ed25519: theirs.ed25519 },
  );
}
