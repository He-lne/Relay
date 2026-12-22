-- Phase 8h/8i: plaintext posts by webhooks and bots, counted per day for the app-wide cap (3000/day). Written in
-- batches by the Guild together with the message counter, never per post.
ALTER TABLE usage_daily ADD COLUMN plain_posts INTEGER NOT NULL DEFAULT 0;
