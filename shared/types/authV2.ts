/**
 * Login v2 contract (Phase 1). The browser derives `authKey` and `wrapKey` from the password with Argon2id;
 * the server only ever sees `authKey`. All binary values are base64url without padding.
 */

export const KDF = {
  /** Argon2id parameters, tuned in the browser (about 300 ms on a mid phone). Stored per user so they can rise later. */
  memoryKiB: 19456,
  passes: 2,
  parallelism: 1,
  saltBytes: 16,
  authKeyBytes: 32,
} as const;

/** GET /api/auth/salt?u=name -> SaltResponse (no-store; unknown users get a stable fake salt). */
export interface SaltResponse {
  salt: string;
  m: number;
  t: number;
  p: number;
}

/** Private keys sealed by the client; the server stores them opaquely and cannot open them. */
export interface KeyBundle {
  /** X25519 public key (raw, 32 B). */
  x25519: string;
  /** Ed25519 public key (raw, 32 B). */
  ed25519: string;
  /** AES-GCM(wrapKey) of the PKCS8 private keys: iv(12) || ciphertext. */
  wrapped: string;
  /** Same private keys wrapped by a key derived from the recovery key: iv(12) || ciphertext. */
  recoveryWrapped: string;
}

/** POST /api/auth/register */
export interface RegisterV2Body {
  username: string;
  displayName?: string;
  authKey: string;
  salt: string;
  keys: KeyBundle;
}

/** POST /api/auth/login (2FA fields as today) */
export interface LoginV2Body {
  username: string;
  authKey: string;
  totp?: string;
  recoveryCode?: string;
}

/** Login/register responses carry the caller's own bundle so the client can unwrap it. */
export interface WithKeys {
  keys: KeyBundle;
}

/** GET /api/keys/:username (signed in) -> public identity keys, for safety numbers. */
export interface PublicKeys {
  x25519: string;
  ed25519: string;
}

/** POST /api/account/password */
export interface ChangePasswordV2Body {
  currentAuthKey: string;
  newAuthKey: string;
  newSalt: string;
  /** Re-wrapped private keys (new wrapKey); recoveryWrapped stays the same. */
  wrapped: string;
}
