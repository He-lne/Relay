-- Phase 7b: richer public profile. All nullable (D1 does not rewrite rows). bio and status_text already exist.
-- status_expires_at is filtered at read time, never written back by a read.
ALTER TABLE users ADD COLUMN pronouns TEXT;
ALTER TABLE users ADD COLUMN status_emoji TEXT;
ALTER TABLE users ADD COLUMN status_expires_at INTEGER;
ALTER TABLE users ADD COLUMN banner_color TEXT;
ALTER TABLE users ADD COLUMN profile_accent TEXT;
