# Phase 2 plan: Data layer

Node: `N` = `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c`. Local commits only. Test-first.

## Slices (separate files, parallelizable)

A. **Guild DO foundation** (`worker/guild.ts`, binding `GUILD`, migration tag v3 `new_sqlite_classes`). SQLite tables: `channels`, `members`, `roles`, `messages` (ciphertext blob, sender, ts, edited_at, reply_to; indexes: (channel,id) and (channel,ts) only), `reactions` (one blob row per message), `pins`, `threads`, `read_state` (one row per user+channel). WebSocket Hibernation API, per-user token bucket in memory, membership checked by the Worker BEFORE forwarding (404 on no access), same rules as ChatRoom. Phase 2 ships create-guild, list/create channel, send/list/edit/delete message, react, pin, mark-read; Phase 3 adds roles UI/invites.
   Directory in D1 (migration 0013): `guilds(id, name, owner_id, created_at)`, `guild_members(guild_id, user_id, joined_at)` only.
B. **Media to R2** (binding `MEDIA`, `worker/r2media.ts`). Client encrypts per file (AEAD, random file key wrapped inside the message), splits into 1-4 MB chunks, `PUT /api/media/:id/:n` through the Worker (size cap per request, same-origin, member check). Thumbnail = separate small object. Ledger in the Guild DO (bytes per user, per guild, per file cap from settings). Cron deletes orphan chunks (uploaded but no message referenced within 1 h) with one R2 list per run (Class A cost counted).
C. **Read state + reactions.** Client marks read at most every 10 s (debounced), server writes one row; reactions: single compact JSON blob per message, updated in the same DO transaction.
D. **Export and delete.** `GET /api/account/export` streams a JSON of the user's own data (profile, settings, chats metadata, own ciphertext messages, key bundle) — never other people's plaintext. `DELETE /api/account` crypto-shreds: drop wrapped keys + passkeys + sessions, queue media delete, anonymize author rows.
E. **Counters.** `/api/admin/usage`: DO row writes, R2 ops, bytes, from in-DO counters flushed hourly (one write); warns at 70 / 90 % of the Relay budget column; degrade rules from DECISIONS (lower limits, never charge).
F. **Settings registry** entries (OPTIONS_CATALOG sections 3, 6, data): read-receipt throttle, max upload size, media quality, auto-delete timers, export; en/ar/fr same change.
G. **Load test** `scripts/loadtest.mjs`: 30 simulated users, accelerated hour, asserts row writes per message <= 3 and total under budget.

## Free-tier cost (Relay column)
- Message send: 1 DO request (WS message is free per DO billing 20:1 ratio on incoming WS messages), 1 message row + ≤2 index writes = 3 rows. 25k msgs/day cap < 85k row budget.
- Read state: ≤ 1 row per user per channel per 10 s while active; no write when unchanged.
- Reactions: 1 row update per reaction (blob), not one row per reaction.
- Media: chunks are Worker requests (1 per 1-4 MB), R2 Class A = 1 per chunk + 1 thumbnail; 800k/month budget = ~26k chunks/day.
- Awake time: Guild DO hibernates; no alarms except the existing 15-min cron.
- Storage: ciphertext only; per-guild cap, 5 GB R2 budget.

## Gates
check + e2e (1440/390, light/dark), code-slop, ui-slop, a11y, security-auditor, pen-test, semgrep, differential, sharp-edges, supply-chain, performance, load test, verification-before-completion.
