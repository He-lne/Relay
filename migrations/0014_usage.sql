-- Daily usage meter (Phase 2): one row per UTC day, incremented in batches, never per message.
CREATE TABLE usage_daily (
  day          TEXT PRIMARY KEY,
  messages     INTEGER NOT NULL DEFAULT 0,
  r2_puts      INTEGER NOT NULL DEFAULT 0,
  upload_bytes INTEGER NOT NULL DEFAULT 0
);
