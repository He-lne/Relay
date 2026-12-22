-- Profile look (name style, avatar frame/shape, card layout, links): one validated JSON string, see shared/profileLook.ts.
-- Additive and nullable (D1 does not rewrite rows).
ALTER TABLE users ADD COLUMN profile_look TEXT;
