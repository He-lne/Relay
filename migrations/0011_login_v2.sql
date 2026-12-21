-- Login v2: the browser derives authKey/wrapKey from the password (Argon2id); the server only keeps
-- HMAC-SHA256(pepper, authKey) and the sealed key bundle. Old password hashes are gone (data is wiped at deploy).
ALTER TABLE users DROP COLUMN password_hash;
ALTER TABLE users ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 2;
ALTER TABLE users ADD COLUMN kdf_salt TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN kdf_m INTEGER NOT NULL DEFAULT 19456;
ALTER TABLE users ADD COLUMN kdf_t INTEGER NOT NULL DEFAULT 2;
ALTER TABLE users ADD COLUMN kdf_p INTEGER NOT NULL DEFAULT 1;
-- Empty means "cannot sign in": no authKey ever hashes to ''.
ALTER TABLE users ADD COLUMN auth_hash TEXT NOT NULL DEFAULT '';

-- Server-only secrets (e.g. the per-deployment login pepper), generated lazily by the Worker.
CREATE TABLE app_secrets (
  name  TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Public identity keys plus private keys the client sealed; the server cannot open them.
CREATE TABLE user_keys (
  user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  x25519          TEXT NOT NULL,
  ed25519         TEXT NOT NULL,
  wrapped         TEXT NOT NULL,
  recovery_wrapped TEXT NOT NULL,
  updated_at      INTEGER NOT NULL
);
