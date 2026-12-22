-- Phase 8g: a manager can pause all invites (raid mode minimum). Kept on the guild row the invite lookup already joins,
-- so the join path costs no extra query. D1 does not rewrite rows for a defaulted column.
ALTER TABLE guilds ADD COLUMN invites_paused INTEGER NOT NULL DEFAULT 0;
