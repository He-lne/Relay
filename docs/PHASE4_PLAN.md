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
