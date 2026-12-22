-- Phase 5 (voice): estimated Realtime SFU egress in kilobytes (decimal, 1 GB = 1,000,000 kB). Kilobytes, not
-- megabytes, so a short call is not rounded to zero. Written in batches by the Guild, never per join or leave.
ALTER TABLE usage_daily ADD COLUMN voice_kb INTEGER NOT NULL DEFAULT 0;
