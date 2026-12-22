-- Phase 9 (B4): push subscription hygiene and push counters.
ALTER TABLE push_subscriptions ADD COLUMN last_seen  INTEGER NOT NULL DEFAULT 0;
ALTER TABLE push_subscriptions ADD COLUMN fail_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE push_subscriptions ADD COLUMN label      TEXT NOT NULL DEFAULT '';
UPDATE push_subscriptions SET last_seen = created_at;
CREATE INDEX idx_push_seen ON push_subscriptions(last_seen);

-- Sends, drops (over a cap or a backed-off push service) and dead subscriptions removed, per day.
-- Written in batches with the message counter, never per push.
ALTER TABLE usage_daily ADD COLUMN push_sent    INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_daily ADD COLUMN push_dropped INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_daily ADD COLUMN push_dead    INTEGER NOT NULL DEFAULT 0;
