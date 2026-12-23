# Relay decisions (answered by Anas, 2026-12-21)

- D1 Encryption: **everything end-to-end** (DMs, group DMs, all server channels). Search is local; previews come from the sender's client; push text generic by default.
- D2 Voice: **Cloudflare Realtime SFU**; 1:1 stays P2P.
- D3 Login: **Argon2id in the browser + passkeys + TOTP**.
- D4 Old data: **delete everything and start fresh** (no import, no archive). Executed at the first deploy of the new version, after showing exactly what will be deleted (D1 tables, Durable Objects, media) and asking Anas to confirm at that moment. Nothing is deleted before that.
- D5 Scale: **10-30 friends, 1-3 servers** on the free plan.
- Delivery: the web version is the test bed; the goal is a real cross-platform app friends can just be sent (PWA link, desktop installer, Android APK; iOS via PWA unless Anas pays for an Apple account). See MASTER_PLAN section 11.
- Budget: **free plan only for now**. No paid features; usage page and warnings; if limits fill, degrade (lower limits, 1080p cap, slower) instead of charging.
- Domain: **stay on workers.dev**. Passkeys and installed apps are tied to that hostname, so the Worker name must be chosen once and never renamed. Plan keeps passkeys optional (password + TOTP always work) so a future move to a custom domain does not lock anyone out.
- Languages: **English, Arabic (right-to-left), French**. i18n and RTL are built into the first UI work (logical CSS properties, `dir` handling, translated strings file per language, locale-aware dates/numbers, bidi-safe message text, Arabic-capable fonts). Every new string goes through the strings system in all three languages.
- Devices: **Android phones and Windows PCs** (plus Mariam/friends' browsers). Priority builds: PWA, Android APK (with phone screenshare), Windows installer. macOS, Linux and iPhone native apps are dropped from the plan unless Anas asks later (iPhone stays PWA-only; no Apple account, no ReplayKit).

## Autonomous-run decisions (agent, 2026-12-21)

- Phase 0 step 8 (rate limits): dropped, as the plan itself proposes (near-zero saving, would loosen per-user limits).
- Tooling (Phase 0 step 1): use `@cloudflare/vitest-plugin` (the renamed `@cloudflare/vitest-pool-workers`) with vitest 4.1 (vitest 5 prints node:inspector errors in workerd). Works with Vite 8 and wrangler 4. Vitest projects: `client` (happy-dom) and `worker` (workerd, real D1 with migrations applied in a setup file). No Miniflare fallback needed.
- Prettier: printWidth 120, trailingComma all (matches existing style, smallest diff). `migrations`, `public`, `package-lock.json` are not formatted.
- Playwright: `@playwright/test` pinned to 1.64.1 to match nixpkgs `playwright-driver.browsers`; `scripts/e2e.mjs` resolves browsers through nix automatically. Four projects: 1440/390 px x light/dark.
- Test files are excluded from the app/worker tsconfigs and checked by `tsconfig.test.json`, so app builds never see test types.
- Named subagents (test-automator etc.) are not registered in this session; use general-purpose agents told to read .claude/agents/<name>.md and act as that role.
- Finding: owner endpoint GET /api/admin/rooms/:id/messages returns plaintext (audited). Kept as-is for now (pinned by test); removed in Phase 2 when all content becomes ciphertext, so no endpoint can return content.
- WS origin failures to return a 403 Response instead of throwing (fixes skipped test).
- Phase 1 (agent): server stores HMAC-SHA256(pepper, authKey) not PBKDF2 (auditor: 100k PBKDF2 can exceed the 10 ms free CPU limit; authKey is already 256-bit). Argon2id via @noble/hashes (pure JS, no WASM). Recovery key is base32 groups (no wordlist). Sender keys moved to Phase 2 (channels do not exist yet).
- Settings page budget: main raw budget 462 kB (i18n pack loader pushed 460.2); gzip 134.9/135.
- Phase 1 login v2 (agent): server hash is HMAC-SHA256(pepper, authKey); the pepper is a random 32 B secret created lazily in D1 `app_secrets` (INSERT OR IGNORE, so racing Workers agree). Admin-created accounts and admin password resets are derived in the admin's browser (authKey + salt + key bundle sent), so the server never sees a password; a reset replaces the user's sealed keys (old history needs their recovery key).
- Passkeys (agent): ES256 + `none` attestation only, discoverable credentials (login options carry no username, so no account enumeration), UV required, rpId = request host. Registering a passkey needs the password again (authKey) so a stolen session cannot plant persistent access. Passkey sign-in is a primary factor only for accounts that registered one; accounts with TOTP still answer TOTP afterwards (existing 2FA rules apply to the session). Sign-in responses carry `passwordNeeded: true`: the sealed keys can only be unwrapped with the password-derived wrapKey, so a passkey-only sign-in on a new device must ask for the password to unlock keys (messaging history stays sealed until then). Synced passkeys that always report counter 0 are accepted; a counter that fails to increase when either side is non-zero is refused.

## Phase 1 security review (2026-12-22)

- Per-username login lockout (10 / 15 min across all IPs) stays: it stops distributed guessing; the cost is a known-name lockout DoS, accepted (the owner can still sign in via passkey, and the limit expires in 15 min).
- Fixed: client refuses server KDF params below the shipped ones; admin password reset deletes the user's passkeys and pending challenges; cron prunes rate_limits older than 1 day.
- Deferred to Phase 10 hardening: pepper as Worker secret, fixed RP_ID/ORIGIN env vars (needs the final domain), TOTP secret encryption, atomic 2FA attempts/passkey cap, re-auth to delete passkeys, JPEG marker edge cases, dropping `wasm-unsafe-eval`, `npm audit signatures`.
- Size budget raised to 466 kB raw / 137 kB gzip after Phase 1 (target 180 kB gzip unchanged).
- Phase 2 media: uploads reserve quota at init (ledger row in the Guild DO); each chunk PUT does one read-only DO check (no row write); unfinished uploads are swept by a per-guild DO alarm (armed only while an upload is pending, deletes by key in one R2 `delete([...])`), not by the global cron. Finalized media is deleted only by its uploader (the server cannot see which messages reference it: bodies are ciphertext). Limits: 4 MiB chunks, 100 MiB per file, 200 MiB per user per day, 2 GiB per guild.

## Phase 2 review (2026-12-22)

- Fixed: chunk size bounded by the reservation, max `chunks + 2` PUTs per upload, post-put re-check (object deleted if the upload ended meanwhile), tombstones keep the daily quota after delete/sweep, R2 puts counted in the Guild and flushed in batches (no D1 write per chunk), daily budgets are a hard 429 stop (checked at most once a minute), every mutation is rate limited, sockets closed on removal, membership cache 15 s, guild creation rate limited and DO initialised first, unread counts capped at 100, one D1 batch on account deletion (max 12 servers per person).
- Accepted for now: owner can add a member by username without consent (replaced by invites in Phase 3); typing events are unvalidated and not socket-capped; finished uploads have no expiry and are not linked to messages (the server only sees ciphertext; Phase 4 adds per-guild retention); the RPC error wrapper stays (keeps 4xx out of the DO error metrics).

## Phase 3 review decisions

- Deferred the seal-poisoning, rotation-trigger and invite-revoke-policy items to Phase 8 (moderation): they need product-level rules, and the exposure is limited to members the owner can already kick.
- Splitting dialogs.tsx (55 kB of the 77 kB GuildShell chunk) into lazy chunks is deferred to Phase 10 bundle work; the main bundle is unaffected.
- Slice G shipped `showEditedMarker` and `quickSwitcherKey` (wired, en/ar/fr). `rulesText` is the server-side rules field edited in server settings (no per-user entry needed). `defaultNotifyLevel`, `slowMode` and `jumpToFirstUnread` are deferred to Phase 4/8, where mentions, notification levels and moderation rules give them behaviour; registering them without behaviour would be dead settings.

## Phase 4 scope

- Shipped core: markdown, mentions (+metadata), reply/edit/delete/react UI, pins, drafts, local search, slow mode. Deferred (infrastructure or product rules needed): stickers, GIF picker, polls in servers, embeds, scheduled messages, reminders, disappearing/view-once, custom emoji, syntax highlighting. Why: each needs R2/proxy/cron design that deserves its own audit; claiming them half-done would be worse than listing them.
- Mention metadata sent beside ciphertext (who is pinged, never content) so the server can count unread mentions without reading messages.

## Phase 5 scope

- Voice on the SFU built against a mock; no E2E voice (deferred, stated in UI); in-tab PTT only; 10 participants max per voice channel; join stops at 25 GB/day estimated egress. Why: the real SFU cannot be reached without a Cloudflare login, and a half-working SFrame is worse than an honest "encrypted in transit".

## Realtime egress (Phase 5 server)

- cf-free-tier.md lives outside this repo, so the Relay row is recorded here: Cloudflare Realtime SFU egress, 1000 GB/month free for the whole account (re-verify against current Cloudflare docs before relying on it). Split: Relay 850 GB/month (month-to-date sum of `usage_daily.voice_kb` over the last 30 days), CyberBuns 150 GB/month reserve. Relay also has a 25 GB/day soft cap. Both are decimal (1 GB = 1,000,000 kB).
- The meter is an upper bound, not a measurement: every participant counts as publisher and receiver, `N x (N-1) x 10.5 kB/s x dt` per interval (10.5 kB/s = 64 kbps Opus plus about 20 kbps RTP/SRTP/UDP/IP overhead). The client must clamp the voice bitrate setting to 64 kbps; the server cannot see the real rate.
- Over the cap: new joins get 429, pulls get 429, and the 5-minute tick ends open calls (`voice-ended`, reason `limit`).
- Server mute/deafen are honoured by clients and enforced at the proxy for NEW pulls (a muted publisher cannot be pulled, a deafened user cannot pull). The server does not force-close tracks already flowing (it does not store mids).

## Phase 6 decisions

- New servers give @everyone `video` and `stream` by default (friends-scale app; owners can revoke per role or channel). Egress is bounded by the per-stream meter and the watch-to-pull model, not by permissions.

## Phase 7 scope

- Shipped: theme builder + accessibility options, profile fields and per-server nickname, notification levels for servers, region and device options. Deferred (listed in BLOCKED.md): local fonts, scheduled themes, per-channel wallpapers, custom emoji/stickers, slash commands, saved replies, translate, shortcut editor, banner images/animated avatars (R2 asset cost needs an audit), activity line, birthday, email digest. Why: only settings with real behaviour ship; each deferred item needs infrastructure or its own audit.
- 2026-12-22: size gate now measures main + static imports (514.0/153.0 kB baseline, budget 520/155); the old main-only number moved with chunk splitting, no real growth in Phase 7.

## Phase 7 UI and accessibility gate (2026-12-22)

- Fixed: focus trap skipped unchecked radios wrongly (Shift+Tab escaped dialogs with radio groups, e.g. notification dialog); PopMenu had no keyboard entry, arrows, or focus return (nickname/notify dialogs lost their opener); phone Settings lost focus when stepping back to the list (Escape then did nothing); profile photo buttons, settings inputs and the primary button were under 44 px; "None" colour button was 37 px wide.
- Deferred: a real screen-reader pass (NVDA/VoiceOver) was not possible here; the e2e audit (e2e/a11y.ts) checks names, 44 px targets, AA contrast on flat backgrounds, overflow, and focus trapping only. Gradient/image backgrounds are not contrast-judged.
- Deferred: the member-panel and chat toolbars were not audited in this gate (outside the Phase 7 surfaces).

## Phase 7 code + performance gate (2026-12-22)

- Fixed: `decideFor` and `bannerContrast` were dead (deleted); 17 helpers un-exported (used only in their own file); `resolved()` is memoised per store state (the notify resolver called it, a full registry pass, for every incoming message); quiet-hours `Intl.DateTimeFormat` cached per zone; `set()` serialised the blob twice; roster refresh kept a new object for every user (all member rows re-rendered), now unchanged users keep identity; first paint: `render()` could overwrite colours painted by theme-init.js (colour-blind palette, font vars) until the extras chunk loaded, now guarded by a `data-boot` flag set by theme-init.js and cleared by the first overlay.
- D1 budget: settings are one blob per user, debounced 2 s and coalesced (a slider drag = 1 PUT = 1 row write; test added). Blob capped by checkBlobLimits. Worst case is about one write per 2 s of continuous editing, far below 85k/day.
- Deferred: registryBehaviour.test.ts only proves each key name is read somewhere in src/ (strings en/ar/fr and real behaviour have their own tests per key family); a per-key behaviour table would be a larger test rewrite. Gradient banner contrast is not judged.

## Phase 8 backend (8a-8e, 2026-12-22)

- Scope shipped so far: permission bits + audit log, timeouts, kick/ban with reason and purge, rotation triggers and seal-poisoning detection, moderator delete and bulk delete, reports with ciphertext snapshots. 8f-8j pending. See PHASE8_PLAN "API as built".
- Report snapshots are capped at the send cap (32,100 chars) instead of 8 KB, because messages that large can exist. Storage stays bounded by 100 open reports per guild.
- Key check is optional on the wire (old clients) and enforced per epoch only when the epoch's creator supplied one. The server cannot verify an HMAC it has no key for; the check lets recipients detect poisoned seals and recover (`POST /keys/reject`), it does not stop a member who copies it.
- Found while wiring: the Guild's RPC wrapper makes public methods swallow thrown errors when called internally, so `setNickname` called `this.authorize` and ignored its failure (the Worker's own pre-check still blocked it). Fixed by an unwrapped private `check`.

## Phase 8f/8g (automod, invites management), 2026-12-22

- Automod is two layers and says so everywhere in the UI: the server enforces only metadata (send rate, mention count), every text rule (words, links, caps, repeat) is evaluated by clients and is advisory. A modified client can skip it. The rules are plaintext config visible to every member (members' apps need them); the audit row records counts, never the words.
- No user regex anywhere: words compile to exact lookups and indexOf globs, input is cut to 4 KB, config capped at 100 entries and 2 KB. The timing test is a guard (hostile inputs finish well under a frame), not a proof.
- Server-enforced actions are reject (429/400) or an automatic timeout (1-60 min) recorded as actor `automod`. Moderators (`manageMessages`/`manageServer`), owners and admins are never limited; exemptions by role and channel.
- Invites: per-member cap 10 (live, not used up), 50 per server; list shows everything only to `manageInvites` holders (others see their own, so invite codes are not leaked to every inviter); revoke by creator or `manageInvites`; `invitesPaused` is a D1 column on `guilds` so the join path stays one query (deviation from the plan's "Guild settings table"). No per-use log.
- Registry: only `automodHideMatches` was added. `defaultNotifyLevel`, `auditRetentionDays`, `invitesPaused` are server-owned values edited in the server settings dialogs; the settings engine has no server-scope store yet, and a registry key nobody can read or write would be the dead setting the plan forbids.
- Server default notification level is a fallback below everything a person chose themselves.
- Audit: each new mod action has a row (`automod.update`, `automod.timeout`, `invite.create/revoke/revoke_all`, `invites.pause`, `channel.slowmode`, `server.setting`). `invite.create` adds one row per invite, so test helpers that create many invites clear that action first.

## Phase 8h/8i (webhooks, bots, slash commands), 2026-12-22

- Shipped: incoming webhooks and per-guild bots with REST + hibernating gateway, slash command picker, manager dialogs, caps, kill switch, audit rows. API: `docs/BOT_API.md`.
- R9 held: no outbound requests of any kind. No outgoing webhooks, no HTTP callbacks; bots hold a socket and answer by REST, so there is no subrequest, SSRF or retry storage.
- Honest plaintext: webhook and bot posts are epoch 0, authored by a synthetic `wh:` / `bot:` id and carry a visible "not encrypted" badge. Bots never receive messages, members or keys, only slash-command interactions the sender chose to send (the picker warns that the command is sent unencrypted). Mentions are defanged server-side and rendered inert client-side. Posting works only in channels a manager switched on (default off).
- Token design: secret (256 bits) plus an HMAC tag over kind, guild, id and secret. The Worker verifies the tag before touching any Durable Object, so unauthenticated floods cost no DO requests and do not touch D1 (no `rateLimit()`); 60 s negative cache and a per-isolate soft limit. The Guild stores only SHA-256 of the secret and compares in constant time. HMAC key lives in D1 `app_secrets`, not a wrangler secret (zero deploy steps; tradeoff: whoever can read D1 can forge tags, but they could already read hashes only, and stored hashes alone still cannot authenticate).
- Free-tier: no alarms, bot sockets hibernate (idle costs nothing), counters batched into `meta` every 10th hit, daily plain-post totals flushed with the message counter (`usage_daily.plain_posts`, migration 0020). Caps layered: 30/min and 500/day per hook or bot, 1000/day per server, 3000/day per site. Owner kill switch (`site_settings.bots`) refuses everything with 503.
- Deviations: same-origin check is not exempted on the hook route; counters in `meta`, no `last_used_at`; `useCommands` and `send` both required; `/bot-slug:command` disambiguates duplicate names; bots use the `manageWebhooks` bit.
- Registry: only `commandPickerEnabled` added (it has real behaviour). The slash list is the only thing it hides.
- Test environment note: `npx playwright install chromium` is needed once, and on NixOS the headless shell needs LD_LIBRARY_PATH from nixpkgs (glib, nss, nspr, dbus lib, atk, cups, libdrm, libxkbcommon, pango, cairo, alsa-lib, libgbm, X11 libs).

## Phase 8h/8i: not done

- Outbound webhooks and bot callbacks (R9, by design). Bots cannot read messages, edit or delete their own, react, or open DMs.
- No attachments, embeds, buttons, select menus or modals in bot replies; replies are text only (2000 characters, light markdown as for members).
- No "last used" time for webhooks and bots, no per-hook avatar upload (colour only), no per-command permissions beyond `useCommands`, no autocomplete callbacks for option values.
- Measured awake time of the gateway DO was checked only by tests (no alarms, no timers); no production measurement.
- A bot that disconnects mid-interaction simply never answers; the interaction expires after 60 s with no stored trace.

## Phase 8 post-review decisions

- **Pending-rotation rule (key poisoning).** The server cannot check that a rotator knows a key, so: every new epoch must come with a public key check; `putSeals` already refuses seals whose check differs; for a flagged (`rotate_pending`) rotation by a non-manager the rotator must hold a seal for the epoch being replaced and that epoch must have a check on record. Brand-new joiners and legacy epochs therefore wait for a `manageChannels` member (owners always qualify). No previous-key proof is sent: a check is public to every seal holder, so asking for it would add nothing.
- **Timeout is total.** Non-admin timed-out members keep `view` only; admins and the owner stay immune (they cannot be timed out). Webhooks and bots are treated as an extension of their creator and pause with them.
- **Revocation on removal** (kick, ban, leave) deletes the member's webhooks and bots rather than flagging them: the creator can make new ones after rejoining, and no dormant tokens linger.
- **Counter durability.** One extra meta write per counter per wake (two for a post: its own and the server's) beats losing counts; plain posts are at most 3000 a day app-wide, so the D1 usage writes are bounded too.
- **Negative cache.** Per token and per isolate: 401 and rate_day (until midnight) always, webhook 404 and plain_off for 60 s. Bot channel errors are not cached (one bot token serves many channels). Turning allowPlain on or off clears the cache in the isolate that handled it; other isolates catch up within 60 s.
- **Audit retention vs flooding.** The log never drops critical actions before ordinary ones, and moderation actions are rate limited per moderator, so a loop cannot flush history. Hard cap 4000 rows.
- **AUTOINCREMENT removed for new Guild objects only**; existing objects keep their tables. Ids may be reused only if the highest-id row is deleted.
- **Deferred**: webhook-name fold and in-memory limit resets (see SECURITY_NOTES).

## Phase 8 UI review: skipped or changed items

- **Slow mode (UI 4/5)**: kept saving instantly (it is its own audit row) rather than folding into the Save draft, but it now uses native radios (arrow keys, one tab stop) and an always-rendered "Saved" status.
- **Sheet backdrop (UI 16)**: a tap on the backdrop is ignored while something is typed (`dirty`); Escape and the close button still close, so nothing is trapped. Applied to the mod dialogs only.
- **Unknown audit settings (UI 16)**: shown as "A server setting was changed" instead of a raw key and value.
- **Bot command option names (UI 15)**: the server does not send the option, so the notice says "A required option is missing" instead of a blank name.
- **Lift-timeout without confirm in MemberPanel (UI 16)**: left as is (reviewer agreed).
- **Timed-out composer (UI 11)**: the server already removes `send` for a timed-out member; the client now also disables the textarea while timed out.

## Phase 9 backend (B0-B7, 2026-12-22)

- **Send dedupe (B0)**: no unique index (existing rows may hold duplicate or empty client ids, and an index would add a row written per message). The Guild looks for the sender's own `clientId` in the channel's last 50 messages and returns the stored message (one row, no second broadcast); parallel duplicates share one in-flight promise. Window of 50 is enough because a retry follows its lost response within seconds; a replay older than 50 messages could duplicate. Same `clientId` with a different body returns the first message (the id is bound into the ciphertext, so honest clients never do that).
- **History cursor (B0, R10)**: `GET .../messages?after=<id>` returns the oldest messages newer than the cursor, oldest first (the usual `before` page stays newest first). Page by the last id.
- **Prefs cap**: the shared prefs object is capped at 2048 bytes, not 1 KB (20 overrides with ids do not fit in 1 KB). Overrides are `{channelId, level, mutedUntil}`; server-wide `level/mutedUntil/dndUntil`.
- **Counters**: push counters accumulate in memory per isolate (`notePush` in `worker/usage.ts`) and are written at most once a minute or every 25 counts, for both the Guild and legacy rooms, instead of riding on the Guild's message flush (one path for both, no per-push D1 write). A recycled isolate loses a few counts. The 3000/day soft cap reads D1's `push_sent` through the Guild's existing 60 s budget check plus the unflushed part.
- **fail_count** only grows (reset by subscribe or the daily refresh): a success writes nothing (R3). 5 refusals (400/401/403) delete the device.
- **Device id**: `GET /api/push/devices` ids are the first 16 bytes of SHA-256(endpoint), base64url (22 characters); the endpoint itself is never returned.
- **Crypto**: one fresh ephemeral ECDH key per device; local timing 0.16 ms per push (25 in about 4 ms wall), well under the 0.4 ms limit, so `PUSH_FANOUT_CAP` stays 25. Production CPU is not measured yet (see BLOCKED.md).
- **Test env**: `vitest.config.ts` now carries throwaway VAPID keys so push is "configured" in worker tests; `room-cache.test.ts` ignores the one push device lookup, `guild-load.test.ts` uses unique client ids (dedupe).
- **Legacy rooms**: DM/group push uses `{k:"dm"}` (plain) or `{k:"mention"}`, `urgency: high`, `Topic` from the room id, no per-room coalescing yet (the Topic collapses queued duplicates at the push service); `c` is the room id and `g` is absent.

## Phase 9 client steps C1-C4 (shell cache, updates, install)

- **Build stamping.** `vite.config.ts` defines `__BUILD_ID__` (sortable `YYYYMMDDHHmm`, or `BUILD_ID` env) and emits `version.json` `{version, build, minBuild}` (`MIN_BUILD` env sets the blocking floor). `scripts/gen-sw.mjs` (run by `npm run build`) adds a content `id`, stamps `sw.js` (`__BUILD_ID__`, `__CACHE_ID__`, precache list: every file in `dist/client` except sw.js, version.json, `_headers`, maps) and appends cache rules to `dist/client/_headers` only. `public/_headers` and `shared/securityHeaders.ts` are untouched (backend agent's area; the drift test still holds).
- **Cache headers deferred to shared.** `sw.js`, `version.json`, manifest `no-cache` and `/assets/*` immutable are appended to the built `_headers`, not asserted in `headers.test.ts`. Move them into `shared/securityHeaders.ts` + a test when that folder is free.
- **Precache size.** All 118 build files (about 2.3 MB raw) are precached so the shell works fully offline, including lazy chunks and all three language packs. Revisit (precache only the main route and cache-on-use the rest) if install size matters.
- **Unstamped worker (dev server)** caches nothing and passes fetches through, so e2e on `vite dev` is unaffected. Real caching is covered by the vm tests in `src/sw/__tests__/sw.test.ts`, not e2e.
- **Kill switch** = `version.json` `{"kill": true}` -> page posts `KILL` -> worker deletes all caches, unregisters, page reloads once. `Set-Cookie` is never visible to a worker, so the "no cookies" guard is belt and braces.
- **Update UX.** `src/lib/swUpdate.ts` (lazy): waiting worker -> toast; ignored 7 days -> banner; `minBuild` above the running build -> blocking `alertdialog` (portaled, `#root` inert). Update posts `SKIP_WAITING`, reloads once on `controllerchange`; 10 s sessionStorage loop guard; defers during a 1:1 call (legacy `calls`). Checks: on start, every 30 min while visible, on becoming visible (throttled 30 min).
- **Deferred in C3.** Guild voice (`src/lib/voice`) calls do not defer an update yet (only 1:1 calls do). An "update available" state is not persisted across a reload other than the 7-day clock.
- **Install UX.** `pwaInstall.ts` split out; early `beforeinstallprompt` is captured in `pwa.ts` (main chunk) and handed over so the lazy chunk never misses it. Banner from the 2nd session, 30-day snooze, hidden standalone, iOS Safari gets Share > Add to Home Screen text. The Settings > Notifications install card now uses `pwaInstall`; the Settings > About card moves with C12.
- **Manifest.** Added `lang`, `dir`, `launch_handler: focus-existing`, one shortcut ("New message", opens the quick switcher via `/?action=switch`); `window-controls-overlay` removed. Deferred: `screenshots` (need real images from `make-icons.mjs`), `share_target` (needs C11 handler), a "servers" shortcut (needs C7 deep links). A test asserts neither is declared early.
- **Registry.** No new registry keys: install snooze/visit counters are local flags, not synced settings. `pushEnabled`/`appBadge` stay with C5.
- **Size.** Initial JS 516.7 kB raw / 154.5 kB gzip (was 515.0 / 153.3): about 3.3 kB / 0.5 kB headroom left.
- **Tests.** Manifest test lives in `src/sw/__tests__/manifest.test.ts` (client vitest only includes `src` and `shared`); `scripts/**/*.test.ts` added to the client project. `e2e/pwa.spec.ts` triggers the update by registering `/sw.js?next=1` for the same scope (Playwright cannot intercept service-worker update fetches) and fakes `beforeinstallprompt`.
- **Env.** On this machine node is not on PATH in agent shells; use `/nix/store/*-nodejs-22.24.0/bin`.

## Phase 9 client steps C5-C12 (push client, offline, outbox, share, About)

- **Push client (C5).** `src/lib/pwaPush.ts` (lazy) owns status, subscribe (explainer first, permission only from its button), key-change re-subscribe, daily `refresh` (404 re-registers the device), device list and removal (own device id = first 16 bytes of SHA-256(endpoint), same as the server). `pwa.ts` keeps only `disablePush` for sign-out. The Notifications tab shows the explainer panel, the device list and an `appBadge` switch; the install card moved to Settings > About.
- **Prefs mirror.** `computePushPrefs` maps channel > server > account notify levels, active mutes and Do Not Disturb (presence `dnd` becomes `dndUntil` far future so the JSON is stable) to the server schema; `createMirror` debounces 2 s per server and sends only changed JSON (last sent kept in localStorage). It runs for the open server (GuildShell starts it; socket open and any settings change schedule it) and only while `pushEnabled` is on and permission is granted. Limit: servers that are not open are not re-mirrored when settings change elsewhere; they are mirrored the next time they open.
- **Registry.** `pushEnabled` (device, hidden from the page, owned by the Notifications tab), `appBadge` (user+device, read by ChatLayout and the service worker), `offlineCache` (device, read by the offline store). All three have en/ar/fr strings and behaviour tests.
- **Service worker (C6, C10, C11).** One IndexedDB `relay-offline` shared by page and worker (`src/lib/offline/db.ts` and the top of `public/sw.js` must stay in step). The page publishes generic strings in the current language, quiet hours and the badge switch (`offline/swBridge.ts`); the worker shows "New message" / "You were mentioned" only, tags by channel id, deep-links `/?guild=&channel=` or `/?room=`, counts the badge itself and clears it on click or when the app is visible, stays silent in quiet hours, and re-subscribes on `pushsubscriptionchange`. Unknown payloads show the generic text with no link. Click on an open window posts `NAVIGATE` (ids only); a closed app opens the URL.
- **Deep link (C7).** `src/lib/deepLink.ts` (main bundle, about 0.7 kB): captures ids from the URL at start and strips them, keeps them in memory, App hands them to ChatLayout only when `me && !locked`. Unknown server -> GuildShell exits to the home view; a channel the person cannot see -> that server's first channel.
- **Offline cache (C8).** `offline/store.ts` writes only whitelisted ciphertext fields (never `text`), skips epoch 0 / plain posts, 200 per channel, 20 channels, per user. With a passcode set every row is AES-GCM sealed with a PBKDF2 key (own per-device salt, 310k iterations) that lives only in memory while unlocked; locked means read nothing, write nothing. Setting, changing or removing a passcode wipes the cache and the search index (they were written under the old protection) and they refill as messages are seen. Sign-out, 401 and "Clear offline data" wipe it; leaving a server clears that server's channels; a 404 on history clears the channel.
- **Search index vs lock (C8).** The plaintext index now seals text, author and mentions with the same key when a passcode is set (ids and timestamps stay clear for ordering and eviction); locked = nothing written, sealed rows skipped. Without a passcode it is still plaintext and the setting's help text now says so.
- **Offline reading limits.** Works while the app is open and the connection drops (the keyring is in memory, ciphertext comes from the cache). A cold start with no network still lands on the sign-in screen: restoring a session offline needs `/api/me`, which we do not cache (it holds settings). Deferred. Reactions are not cached and show again online.
- **Outbox (C9).** `offline/outbox.ts`: ciphertext + clientId, 50 items, 7 days, 32 kB each, serial flush 250 ms apart, stops on offline/401/429/5xx, marks 4xx as failed with no retry loop, one 409 retry after re-encrypting with the retained old epoch (`ring.load`, decrypt old, encrypt current, same clientId). The queue is plain ciphertext on purpose so the service worker can flush it without a key. Text only; direct and group chats keep their existing online-only send path (they do not use the Guild send path), so offline send there is not offered. The composer shows the queued item with "Not sent yet" / Retry / Delete; the socket copy or the flush response replaces it.
- **R10 cursor deferred.** The reconnect path still refetches the first history page instead of `?after=`: an `after` cursor would miss edits and deletions that happened while disconnected, which is worse than one extra read per reconnect. `guildApi` has no `after` wrapper yet.
- **Background Sync (C10).** Tag `relay-outbox`, registered when a message is queued; the worker sends in order for the user id the page published, removes sent items, stops on 401, leaves 409 for the app, marks other 4xx failed, throws on 429/5xx so the browser retries. Not covered by e2e (Playwright cannot fire a real sync); the worker logic is unit tested against a fake IndexedDB.
- **Share target (C11).** Manifest `share_target` POST multipart to `/share-target`; the worker stores title/text/url and up to 5 files in the temp `share` store (10 minute TTL, purged on each share), redirects to `/?share=<id>`. After unlock the lazy `SharePicker` lets the person choose server and channel and puts the text in that channel's composer draft, then opens it (the normal encrypt path sends it). Files are stored but not sent yet (media upload needs the chunked R2 path); the picker says so. No GET fallback page: with the manifest set to POST nothing issues a GET, and a browser without the worker never offers the target.
- **About (C12).** Settings > About (`AboutPanel`, lazy): version, build, worker state, last check and a real `registration.update()` check, install card, offline cache size and queued count, Clear offline data (keeps the outbox), push devices, changelog link to the repository commits.
- **Initial JS budget.** Main grew from 516.7 / 154.5 kB to 518.6 / 155.1 kB (deep link capture, lock-time seal hook, About label strings, outbox wiring in App). The settings engine import I first added to ChatLayout cost 35 kB and was made lazy. gzip budget raised from 155.0 to 155.5 kB (raw 520 unchanged) to fit the 0.6 kB of main-bundle code that cannot be lazy (URL capture must run at start; lock must drop the key).
- **Not done / deferred.** e2e of a real notification through CDP `ServiceWorker.deliverPushMessage` (the worker skips pushes while any window is visible, which headless Chromium always has); real-device checks (V2); servers shortcut and screenshots in the manifest; Guild voice does not defer updates.

## Phase 9 review fixes (2026-12-22)

- Real 404 for missing `/assets/*` rejected (would put every asset request through the Worker, free-tier invocation cost); service worker guards instead. See SECURITY_NOTES.md.
- Subscribe rate limit 15/h per user (D1 write), skipped when the same device re-posts identical keys.
- Visible-window pushes now show a silent notification that is closed after 1 s (Safari revokes subscriptions that push silently) and message the page.
- Mentions use a separate push `Topic` (channel id + ":mention") and `renotify: true`.
- flushOutbox and pushsubscriptionchange first ask `/api/me` and compare to the stored uid; a 401 there clears the outbox.

## Phase 9 UI and client security fixes (2026-12-22)

- Update screen: while a call defers the update, a banner replaces the blocking screen (it covered the hang-up button). The bottom banners (update toast, install banner, "chat not available" notice) share one fixed stack in `PwaHost`, above the composer and the home indicator.
- Deep links: each tap carries a new target object, so the same notification can be tapped again; a missing chat or server shows a notice and moves focus to it (`DeepLinkNotice`).
- Offline cue for direct messages and groups is a small top pill (`OfflineCue`, lazy); channels keep the full banner. One polite live region carries "back online" and the outbox announcements.
- Deleting an unsent message asks first (Delete / Keep). "Clear offline data" asks first and says unsent messages stay.
- Count and size strings use plural keys and `Intl.NumberFormat` units (en, fr, ar with all Arabic plural forms).
- PBKDF2 raised to 600k for new verifiers and the seal key, derived in parallel; see SECURITY_NOTES.md for measured latency and the short-PIN limit.
- **Skipped (pure nits or not cheap):** Escape/Cancel in the share picker still discards the shared item (that is what Cancel means; the item expires in 10 minutes anyway). Allowing a longer passphrase instead of a 4 to 8 digit PIN (the lock screen keypad is numeric; a design change, not a fix). Re-keying existing 310k verifiers automatically (they are upgraded when the PIN is next changed; the PIN is never stored, so it cannot be done silently). `pwa.share.failed` and `pwa.share.sent` strings are now unused and left in the packs.

## Phase 10 decisions (agent, 2026-12-22)

- Audit agents' tests were never run before hand-over: 13 failed; triaged by hand (10 test bugs, rest real findings), see docs/PHASE10_FINDINGS.md.
- `PEPPER` Worker secret, fail closed outside `MODE=test|dev`: a pepper stored in D1 next to the hashes protects nothing against a database dump. Local runs get a generated `.dev.vars` (`scripts/dev-vars.mjs`).
- Only `ORIGIN` is a pin variable (no `RP_ID`): rpId is its hostname, one setting cannot drift from the other.
- TOTP sealing uses AES-GCM with a key derived from the pepper (`v1.` prefix; legacy plaintext still readable) so no migration or wipe is needed.
- Attempt counter claims an attempt before checking the code (atomic `UPDATE ... RETURNING`): five attempts total, the fifth wrong code ends the challenge with 401.
- Socket limits: 10 per person per server, 300 frames per 10 s per socket (typing and voice flags are far below that).
- Upload quota keeps a separate `reserved` column (guarded `ALTER TABLE` at Guild start) instead of a migration: the DO schema is created in code.
- With an app passcode, guild drafts live in memory only: they are synchronous plaintext today and sealing needs async crypto on every keystroke.
- Durable Objects are not wiped at first deploy: their ids come from the old D1 and are unreachable afterwards (DEPLOY.md explains).
- `a12-audit.spec.ts` is opt-in (`A12=1`): it is a 10 minute data collector per project, not a pass/fail test.
- Webhook/bot name collision check runs at creation (D1 query for usernames and display names plus the Guild's nicknames), not per posted message.
- The D1 `LIMIT 1000` on blocks in the members list is a guard; a person with more blocks than that sees extras for the rest.
- Production dependencies pinned exactly; `npm audit fix` applied (dev chain ws -> miniflare -> wrangler).
- DEPLOY.md recommends deleting and recreating the D1 database for the wipe (one step, nothing left behind), with DROP TABLE as the alternative.

## 2026-12-22: stickers, GIFs, polls, view once, live banners, wallpapers

- **One envelope for rich messages.** A poll, sticker, picture or view-once message is ordinary end-to-end encrypted text that starts with `<rx:BASE64URL(JSON)>` (src/lib/guilds/rich.ts). The server needed no new message type; older apps show the raw text. Payloads are validated strictly when read.
- **Poll votes are reactions** (the number emoji 1 to 10). The server never learns the question, the options or who voted. Cost: the end time and "one answer" rule are enforced by the app only.
- **Pictures** are sealed with the channel key (AES-GCM, bound to the upload id, channel and epoch) and stored as ciphertext in R2 through the existing media routes (shared/crypto/blob.ts). The token carries the epoch the file was sealed under.
- **No outside GIF service.** GIFs come from your own library (IndexedDB on the device). A Giphy or Tenor search would need your API key and would leak search terms; add it later only if you want that trade.
- **Disappearing messages are server-side** (`expiry` table in the Guild object, deleted by the alarm). Never queued offline, because the timer has to start when the server receives them. View once also gets a one-day server timer.
- **Banners** are a short validated string in `banner_color` (shared/banner.ts), so no CSS can be injected. **Wallpapers** are local to the device (a picture is never uploaded).
- **Appearance** shows mode, one colour palette (sets the app and bubble colour together) and wallpapers by default; the old light and dark styles, bubble gradients, shapes and tools sit under "More options".
- Initial JS budget raised from 520 to 524 kB raw and 155.5 to 157.5 kB gzip (target is still 180 kB gzip).

## 2026-12-23: design and logic pass

- **Profile look is a public profile field, not a registry setting.** Like the banner and accent, it is shown to other people, so it lives on the account (`users.profile_look`, migration 0022, additive, nullable) and is validated by `shared/profileLook.ts`. The registry holds private preferences. This deviates from "everything through the settings registry"; the look still has en/ar/fr strings and tests (shared, worker, client).
- **Only allowlisted values are stored or drawn** (fonts, effects, frames, shapes, layouts, hex colours, https links, max 4). The API takes an object and the Worker rebuilds the canonical string; the share code `RLK1-...` carries banner, accent and look, never links.
- **Not built this session:** animated/GIF avatars and uploaded banner pictures (the avatar pipeline re-encodes; banner images need new storage), per-server profile avatar/banner/bio, badges, folders/swipe menus/voice-note UI redesign, command palette, full phone and RTL screenshot coverage (see UI_REVIEW.md). Logged in GAPS.md.
- **Design kit** (`src/components/kit.tsx`, tokens in `src/index.css`): Button, IconButton, Badge, Skeleton, EmptyState, Tabs. Not yet adopted screen by screen; the server shell now uses the accent colour instead of hard-coded sky blue.
- **App.tsx loads the settings store lazily** (`forgetSettings`) because the registry is ~35 kB of the initial bundle. Budget unchanged (524 kB / 157.5 kB).
- **Reaction keys use a null-prototype object** (any string is allowed because polls ride on reactions).
- **/members binds the ids as one JSON parameter** (D1 allows 100 bound parameters; a full server has 100 members). Not provable locally: miniflare's SQLite does not enforce the 100 limit, so there is no failing test for it.
