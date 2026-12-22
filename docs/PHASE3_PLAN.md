# Phase 3 plan: Discord structure (servers, channels, roles, permissions, invites) + channel keys

Node: `N` = `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c`. Local commits only. Test-first. D1=everything end-to-end, so this phase also delivers the **channel sender keys** deferred from Phase 1.

## Slices

A. **Permission engine** `shared/permissions.ts` (pure, no I/O). 30-bit bitfield (view, send, embed, attach, react, mentionAll, manageMessages, manageChannels, manageRoles, manageServer, kick, ban, invite, connect, speak, video, stream, muteOthers, deafenOthers, priority, admin). `compute(member, channel)`: owner = all; `@everyone` role base; OR of member roles; ADMIN bypasses; channel overrides in the Discord order (@everyone deny/allow, roles deny/allow, user deny/allow); VIEW denied hides the rest. Role hierarchy rule: you can only edit roles and members below your highest role. Property tests (monotonic, owner/admin bypass, deny beats lower allow, hierarchy).
B. **Channel keys** `shared/crypto/channelKeys.ts` (WebCrypto only). Each channel has epoch keys (32 B random, AES-256-GCM). Epoch key is sealed per member to their X25519 identity key (ephemeral ECDH + HKDF + AES-GCM, AAD = guild|channel|epoch|recipient). Message = `e2e1.<12-byte nonce b64url (16 chars)>.<ciphertext b64url>` (matches the existing E2E_RE), AAD = guild|channel|epoch|author|messageKind. Server stores `epoch` next to each message (no extra row). Rotation: new epoch on every member removal/ban/role change that removes VIEW, plus weekly (client-driven on next send); removed members get no key for the new epoch. Known-answer + round-trip + tamper tests.
C. **Guild DO structure.** Tables: `roles(id,name,color,position,perms)`, `member_roles(user_id,role_id)`, `categories`, channels gain `category_id,type (text|announcement|forum|voice),private,topic,position`, `overrides(channel_id,kind,target,allow,deny)`, `channel_keys(channel_id,epoch,recipient,sealed)` (rows only at epoch rotation, one per member). The Guild evaluates `compute()` on EVERY action server-side (send, list, react, edit, delete-others, manage-*, key fetch, ws events filtered per channel). Owner stored in DO `meta`. Role/override edits write one row each and broadcast `structure` events.
D. **Invites + membership** (D1 migration 0015): `guild_invites(code,guild_id,created_by,expires_at,max_uses,uses)`, `guild_bans`, `guilds.rules`. Routes: create/list/revoke invite (INVITE perm), preview (`GET /api/invite/g/:code` returns name/member count only), join (`POST`, requires `accept:true` when rules set; atomic uses++ and member insert), leave, kick, ban/unban. Replaces owner add-by-username (removed, tests updated). A joiner starts with no channel keys: a connected member's client sees `keyless` on the guild socket and uploads sealed keys; until then the joiner sees "waiting for keys" (UI) and cannot read history before their epoch.
E. **Client library** `src/lib/guilds/*`: API client, key manager (unwrap own identity, fetch+unseal epoch keys, in-memory only), `encryptMessage/decryptMessage`, socket with reconnect, unread/mention counts from `listChannels`.
F. **UI** (lazy chunk `GuildShell`, main bundle untouched): server rail, channel tree (categories, drag/keyboard reorder), member panel grouped by role with presence from the Lobby, channel header with topic, quick switcher (Ctrl/Cmd+K), unread/mention badges, create-server, invite dialog, join screen with rules, roles and channel-permission editors, "waiting for keys" state. Friends/DMs stay in the existing sidebar (a rail item "Direct messages"). 1440 and 390 px, light/dark, en/ar(RTL)/fr, 44 px targets, focus management.
G. **Settings registry** (OPTIONS_CATALOG 6 server owner/admin + 3 reading): server scope: `rulesText`, `defaultNotifyLevel`, `slowMode`, `showEditedMarker`, `jumpToFirstUnread`, `quickSwitcherKey`; each wired to behaviour or not added.

## Free-tier cost (Relay column)
- Permission eval: in-memory per request in the DO (roles loaded from SQLite, cached in DO memory; invalidated on structure writes). 0 extra rows.
- Messages stay at 2 rows; epoch column is inside the message row.
- Channel keys: one row per member per rotation (30 members x rare rotations = tiny).
- Invites/joins/bans: D1 writes only on those events.
- Structure edits: 1 row each + one broadcast (outgoing WS free).
- Guild socket: hibernating; presence comes from the existing Lobby socket, no new per-user DO.

## Gates
check + e2e (1440/390 x light/dark), code-slop, ui-slop, a11y, security-auditor, pen-test (IDOR across channels/guilds, override bypass, key endpoints), semgrep, differential, sharp-edges, supply-chain (no new deps), performance, verification-before-completion.
