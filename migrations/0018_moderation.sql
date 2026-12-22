-- Phase 8c: a ban can carry a short plaintext reason (the UI says so). Nullable, D1 does not rewrite rows.
ALTER TABLE guild_bans ADD COLUMN reason TEXT;
