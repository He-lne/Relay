# Phase 4 plan: messaging in servers

Scope decision (logged in DECISIONS): ship the messaging core that makes servers usable and keeps every feature E2E and inside the free tier. Items needing new infrastructure or product rules (stickers, GIF proxy, polls, embeds, scheduled messages, reminders, disappearing/view-once, threads-as-channels, custom emoji) are listed in `docs/BLOCKED.md` as "deferred, not blocked" and are not claimed done.

## In scope (test-first, small steps)

A. **Markdown (client only, safe).** `src/lib/guilds/markdown.ts` parses a subset into a typed AST (bold, italic, strike, inline code, fenced code, quote, spoiler `||x||`, links http(s) only, lists, @user/@role/@everyone/#channel tokens). React renderer builds elements from the AST (never HTML strings). Syntax highlight is NOT added (dependency/size); code blocks are monospace with copy button. Fuzz test: no input produces an element tree with a non-http(s) href or any raw HTML.

B. **Mentions.** Plaintext tokens inside the ciphertext: `<@userId>`, `<@&roleId>`, `@everyone`, `<#channelId>`. Because the server cannot read ciphertext, the sender also sends `mentions: { users: string[] (≤10), roles: string[] (≤5), everyone: boolean }` as metadata (documented in DATA_MAP: reveals who was pinged, not content). Server validates: users must be members who can VIEW the channel; `everyone`/roles require `mentionAll`; otherwise 403. Storage: new table `mentions(message_id, user_id)` (≤10 rows, only when used) + `read_state.mentions` counter per user incremented via one UPDATE per mentioned user. `ChannelInfo.mentions` (unread mention count) returned by `structure`; cleared by markRead. Composer autocomplete for `@` and `#`.

C. **Message actions UI.** Reply (existing `replyTo`, quoted preview), edit own message (existing `edit`), delete (own, or manageMessages), reactions (existing `react`; picker with a small built-in emoji set, no network), copy text.

D. **Pins.** DO table `pins(channel_id, message_id, pinned_by, at)` cap 50/channel; `POST/DELETE /channels/:id/pins/:messageId` need `manageMessages`; `GET /channels/:id/pins` returns messages; broadcast `{type:"pins",channelId}`. UI: pin icon, pinned drawer.

E. **Drafts per channel** (localStorage, cleared on logout via existing clearAllDrafts) and **local search**: IndexedDB index of decrypted messages the device has seen (`src/lib/guilds/searchIndex.ts`), operators `from: in: has: before: after: mentions:`, search panel in shell. Index lives only on device, wiped on logout, capped (50k messages, oldest evicted).

F. **Settings (registry + en/ar/fr, wired):** `markdownEnabled` (bool), `confirmEveryoneMention` (bool, default true), `searchIndexEnabled` (bool, default true), `messageGrouping` (enum cozy/compact). Server scope: `slowMode` seconds (0-21600) enforced in the DO via last-send per user in memory + a column-free check (per-user `lastSend` map rebuilt lazily; best effort), edited in channel settings.

## Free-tier cost (Relay column)

- Message send: unchanged 2 rows (+1 per mentioned user, max 10; worst case 12; typical 2). Load test asserts ≤2 rows for non-mention messages and ≤ 2 + mentions otherwise.
- Pins: 1 row per pin/unpin, rare. Reactions unchanged (1 row JSON).
- Search/drafts/markdown: zero server cost. Slow mode: in-memory, zero rows.
- Bundle: markdown + search lazy inside the GuildShell chunk; main bundle must stay ≤ 466 kB raw.

## Security checks

Markdown never emits HTML; links `rel="noopener noreferrer"` and http(s) only; mention metadata validated server-side (membership, VIEW, mentionAll); pin/delete permission tests per bit; search index wiped on logout; no plaintext in logs.

## Gates

npm check, e2e (1440/390, light/dark), reviewers (code, ui, a11y, security, perf), semgrep, verification.

## Auditor corrections (cf-free-tier-auditor, 2026-12-22, Relay column, checked against worker/guild.ts, usage.ts, guilds.ts)

Verdict: the plan fits the free tier. Four design points must change before building (R1-R4); the rest are notes.

### Estimate (2 heavy users, ~1,500 msgs/day each is the upper bound; budget is 8,000 msgs/day in usage.ts)

| Resource                                                                                 | Estimate/day                                                                  | % of Relay budget               |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------- |
| Worker requests (send + react/edit/delete + markRead + structure + pins GET)             | 8k msgs + ~4k actions + ~2k reads = ~14k                                      | ~16% of 85k                     |
| DO requests (1 per Worker call + socket upgrades; outbound socket events are NOT billed) | ~14k                                                                          | ~16% of 85k                     |
| DO rows written, plain message                                                           | 2 (row + `messages_channel` index entry; index writes count) = 16k at 8k msgs | ~19% of 85k                     |
| DO rows written, with k mentions (as planned)                                            | 2 + k (+ index if rowid table) + k counter UPDATEs                            | up to 12-22 per message, see R1 |
| DO rows read                                                                             | send ~10 reads, structure ~(5 + up to 100) per visible channel                | far under 4.5M                  |
| DO GB-s                                                                                  | hibernating sockets; unchanged                                                | low                             |
| CPU                                                                                      | send ~2-5 ms today; see R4                                                    | watch the 10 ms cap             |

### Required changes

R1. Mention writes are mis-estimated and unbounded for `@everyone` / roles.

- "(+1 per mentioned user, max 10)" ignores `@everyone` and `@role`, which expand to every member (per-user counter UPDATEs = N rows each) and breaks the "worst case 12" claim. Index entries also count as rows written: a rowid `mentions` table with a `(message_id,user_id)` key is 2 rows per mention; make it `WITHOUT ROWID` (1 row).
- `UPDATE read_state ... SET mentions = mentions + 1` does nothing when the user has no `read_state` row yet (rows only exist after the first markRead). It needs an upsert, so it is a real write per user.
- Fix: drop the `read_state.mentions` counter. Store at most one `mentions(channel_id, message_id, user_id)` WITHOUT ROWID row per explicitly mentioned user (cap 10), plus a single row with `user_id = '*'` for `@everyone` and `'&roleId'` for roles (cap 5). Derive the unread mention count in `listChannels` the same way `unread` is derived now: `COUNT(*) ... WHERE channel_id=? AND message_id > last_read AND user_id IN (me,'*',my roles) LIMIT 100`. markRead then needs no extra write (it already writes nothing when nothing advanced). Worst case per message = 2 + 10 + 5 + 1 = 18 rows, typical 2; update the load-test assertion to `2 + explicit users + roles + (everyone ? 1 : 0)`.
- `remove()`, `deleteChannel()`, `removeMember()` and `anonymize()` must also delete the matching `mentions` rows (today `remove` only deletes `messages` and `reactions`); otherwise mention rows leak storage and give phantom badges. Decide that `edit` cannot change mentions (no re-ping), or count it as another write.
- The `message` socket event must carry `mentions` so clients bump badges locally. Do not make clients refetch `structure` on a ping (1 Worker + 1 DO request plus up to 100 rows read per channel each time).

R2. Slow mode as designed does not work, and "column-free" is wrong.

- The in-memory `lastSend` map is wiped whenever the Guild DO hibernates (about 10 s idle; the constructor re-runs and `typingAt` / `buckets` have the same property). Any slow mode above ~10 s is bypassed by waiting for hibernation or after an eviction, so "best effort" means "mostly off".
- The per-channel `slowMode` value itself must persist, so it needs a real column: `channels.slow_mode INTEGER NOT NULL DEFAULT 0`, added with an idempotent `ALTER TABLE` in `ensureStructureSchema` (the CREATE TABLE IF NOT EXISTS will not add it to existing guilds). Setting it is one row write via `editChannel`, not "zero rows".
- Enforce from durable data with no extra writes: when `slow_mode > 0`, check the memory map first, and on a miss run `SELECT created_at FROM messages WHERE channel_id=?1 AND author=?2 ORDER BY id DESC LIMIT 1` bounded by `id > (max id) - 200` (rows read are cheap, at most about 200 per send, only in slow channels). Zero rows written; survives hibernation. Known gap: deleting your last message resets your timer (acceptable, say so).
- Order inside `send`: check slow mode after the permission check and before `take()` so a rejected send does not spend a token, return 429 with the remaining seconds, and record the time only after the INSERT succeeds. Exempt users with `manageMessages` or `manageChannels` (state it in the plan). Edits, reactions and uploads are not slow-moded. Client shows a countdown.

R3. Pins: details that change cost or leak.

- New table `pins(channel_id, message_id, pinned_by, at)` must be `WITHOUT ROWID, PRIMARY KEY (channel_id, message_id)` so a pin is 1 row (a rowid table plus its index is 2). Cap check is `COUNT(*)` on the PK prefix, at most 50 rows read. Add `pins` creation to the constructor schema (tables are created there, not by migration).
- `{type:"pins",channelId}` must go through `broadcastTo` (view-permission filtered), not `broadcast`, which sends to every socket and would leak pin activity for private channels. Carry `{messageId, pinned}` in the event so clients patch locally instead of each online member doing a GET (online members x (1 Worker + 1 DO request) per pin).
- Delete a pin when its message is deleted (`remove`) or the channel is deleted; GET /pins joins `messages` (and reactions) with a hard LIMIT 50. Pin/unpin must also run `take()` (rate limit) and viewChannel like the other methods; add `pin`, `unpin`, `pins` to `RPC_METHODS` and the Worker routes in worker/guilds.ts, otherwise 4xx errors surface as uncaught DO exceptions.
- Cost: 1 row per pin/unpin, 1 Worker + 1 DO request each; negligible.

R4. CPU and per-event fan-out (10 ms cap applies to the DO invocation).

- `broadcastTo` already calls `channelPerms` (membership query, roles query, overrides query, then compute) once per open socket per event. Adding mention validation (up to 10 users + 5 roles, each with `viewChannel`-style checks) multiplies that. Compute the channel's viewer set once per send (reuse one `overridesFor` read plus one `memberContext` per distinct user, memoised in a local Map) and use it for both mention validation and fan-out. Cap sockets-per-event work accordingly; at 10 online members this is ~40 small queries today, so measure it in the perf gate rather than assume.
- Reject duplicates in `mentions.users` before validating, and reject unknown or non-viewing users with 400, not a silent drop, to avoid an oracle for who can see a private channel (use the same 403 for `@everyone` without `mentionAll` as planned). Server cannot check that tokens exist in the ciphertext, so a client can ping without tokens; the caps (10 / 5 / one everyone) and the existing token bucket are the only bound; say this in DATA_MAP.
- Markdown, search, drafts: client only, zero Worker/DO cost (confirmed).

### Confirmed fine

- New socket events are server-to-client only; outbound WebSocket messages are not billed as DO requests. The only client-to-server socket event stays `typing` (already throttled to 1 per 2 s and not persisted). Do not add new client socket events (presence, pin or mention acks): each incoming socket message bills at 20:1 and wakes a hibernated DO.
- Reactions (1 JSON row), edits and the D1 usage counter (one D1 write per 25 messages, plus one on socket close) are unchanged and fine. The 8k/day message hard stop in usage.ts still bounds every row estimate above: worst case 8k x 18 = 144k rows would exceed 85k only if every message pinged 10+ people, so keep R1's caps and let the load test assert them.
- Settings (F) other than `slowMode` are local; `slowMode` rides `editChannel` (existing Worker route, 1 request).
