-- One settings document per user: an opaque string (sealed by the client in a later phase), up to 16 KB.
-- `version` is bumped on every write; the client sends the version it last saw (optimistic concurrency).
CREATE TABLE user_settings (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  blob       TEXT NOT NULL,
  version    INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
