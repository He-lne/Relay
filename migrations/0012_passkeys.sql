CREATE TABLE passkey_credentials (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cred_id      TEXT NOT NULL UNIQUE,
  public_key   TEXT NOT NULL,
  counter      INTEGER NOT NULL DEFAULT 0,
  name         TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX passkey_credentials_user ON passkey_credentials(user_id);

-- One-use challenges; expired rows are deleted in the same batch that inserts a new one (no cron).
CREATE TABLE webauthn_challenges (
  id         TEXT PRIMARY KEY,
  user_id    TEXT REFERENCES users(id) ON DELETE CASCADE,
  challenge  TEXT NOT NULL,
  purpose    TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX webauthn_challenges_value ON webauthn_challenges(challenge);
CREATE INDEX webauthn_challenges_expiry ON webauthn_challenges(expires_at);
