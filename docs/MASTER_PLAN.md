# Relay master plan: a Discord-class app, encrypted, fast, and free-plan friendly

Written 2026-12-21 from a full code audit (file:line facts below are from that audit). Approve the open decisions (section 2), then run one phase per session.

## How to start a session

Open Claude Code in `~/Anas/Projects/Relay` and paste:

> Continue Relay. Read `relay.md`, then `docs/MASTER_PLAN.md`. Do the first phase not marked Done. Follow the phase loop in section 3 exactly: `/plan` first and stop for my go, then build test-first, then run the gates. Report in plain language when the phase is done. Ask me only when blocked or before anything that costs money.

## Customization rule (applies to every phase)

Maximum options for users, moderators, admins, server owners and the app owner. `docs/OPTIONS_CATALOG.md` is the full list. Every feature is built with its settings registry entries (key, scope, default, permission, label) in the same change; a feature that hard-codes a behavior someone could reasonably want to change fails the gates. The settings engine (registry, scopes, search, presets, import/export, reset) is built in Phase 0 and the catalog sections are delivered with the phase noted in section 4.

## 0. Honest limits (read once)

- "Impossible to breach" is not something any app can promise. This plan gets as close as is realistic: no known-injection classes by construction (lint + tests), encrypted data everywhere the design allows, and every phase ends with an audit gate. Residual risks are listed in section 9.
- Perfect E2E and Discord-style server features pull in opposite directions (server-side search, previews, push text, moderation). Section 2 D1 gives the choice.
- Everything must fit the free plan with the Relay column of `~/Anas/Claude/references/cf-free-tier.md` (85k requests/day, 85k DO rows written/day, 4.5 GB DO storage, 5 GB R2 once media moves). Every phase gets a free-tier estimate before it is built.

## 1. Where Relay is today (audit)

- Telegram-style: DMs, groups, secret chats. No servers/channels/threads/roles/voice channels/screenshare.
- Calls are 1:1 WebRTC only (`src/lib/calls.ts:85`), 720p30 ideal, no bitrate cap, no codec choice, no device picker, no volume slider. AI noise suppression exists (`src/lib/audio.ts`). `Permissions-Policy: display-capture=()` blocks screenshare (`public/_headers`).
- Security is already decent: every SQL query is bound; only constant fragments are interpolated; strict CSP except `style-src 'unsafe-inline'`; PBKDF2 at 100k iterations (weak); CSRF origin checks; magic-byte upload checks; no `innerHTML`.
- Biggest gaps: normal chat bodies and media are plaintext in D1 and Durable Object SQLite; PBKDF2 is weak; no tests; 1,700-line components; 60 s room-list polling; media in DO SQLite will hit the 5 GB cap; D1 write on every rate-limited call.

## 2. Decisions: ALL ANSWERED, see `docs/DECISIONS.md` (original options kept below for reference)

D1 **Encryption model.** (a) Recommended: everything is end-to-end encrypted with per-channel sender keys (Megolm style): DMs, group DMs, private channels, and server channels. The server stores only ciphertext and metadata. Cost: search runs on your device's local index, link previews are fetched by the sender's client, push notifications show "New message" unless you opt in. (b) Hybrid: E2E for DMs and private channels; public channels encrypted at rest with a Worker-held key (protects a database leak, not a server compromise). (c) At-rest only. Choose a, b or c.
D2 **Voice/video backbone.** Recommended: Cloudflare Realtime SFU (1,000 GB/month free egress shared with TURN) for voice channels and group screenshare; plain P2P for 1:1 DMs. Table in section 6 shows what 1,000 GB buys.
D3 **Login.** Recommended: derive an auth key in the browser with Argon2id (WASM), send only a hash of it (the server never sees the password), which also unlocks the E2E key hierarchy. Passkeys (WebAuthn) and TOTP as extra factors. Replaces PBKDF2 100k.
D4 **Data migration.** Existing messages are plaintext. Recommended: keep the current deployment as the legacy read-only archive for one release, ship the new schema alongside, and offer a one-time client-side import that re-encrypts your own history. Or start clean. Choose.
D5 **Scale target.** Recommended design target: 10–30 friends, 1–3 servers. The free plan cannot honestly carry a public Discord; section 8 shows the ceilings.

## 3. The phase loop (every phase, no exceptions)

1. `/plan <phase>`: brainstorm, `mp-to-spec`/`writing-plans`, `cf-free-tier-auditor` on the plan, stop for approval.
2. Build in small test-first steps (`test-driven-development`, `incremental-implementation`). Use `backend-developer`, `websocket-engineer`, `frontend-developer`, `ui-designer` subagents in parallel for independent parts (separate files only).
3. Gates, in order, all must pass:
   - `npm run check` (add format, oxlint, typecheck, vitest, build) and the Playwright e2e at 1440 px and 390 px, light and dark.
   - `code-slop-reviewer` + `ui-slop-reviewer` (+ `impeccable` critique, `web-design-guidelines`, `accessibility-tester`).
   - Security: `semgrep` skill with the project rules (section 5), `differential-review`, `sharp-edges`, `security-auditor`, `/security-review`. Findings are fixed, never waived silently.
   - `performance-engineer`: bundle budget (section 7) and `cf-free-tier-auditor` re-estimate on the real code.
   - `verification-before-completion`.
4. Commit, deploy to a staging Worker first, smoke test with two browsers, then production. Update `relay.md` and this table.

## 4. Phases

| #   | Phase                                                                              | Status |
| --- | ---------------------------------------------------------------------------------- | ------ |
| 0   | Foundations: tests, tooling, split giants, kill polling                            | Done   |
| 1   | Security core: Argon2id login, passkeys, key hierarchy, strict CSP                 | Done   |
| 2   | Data layer: Guild Durable Objects, encrypted schema, R2 media                      | Done   |
| 3   | Discord structure: servers, channels, roles, permissions                           | To do  |
| 4   | Messaging: threads, mentions, markdown, emoji, search, reactions                   | To do  |
| 5   | Voice channels on the SFU, audio controls                                          | To do  |
| 6   | Video, camera, screenshare up to 4K, video controls                                | To do  |
| 7   | Customization: profiles, themes, layout, notifications                             | To do  |
| 8   | Moderation, audit log, bots/webhooks, invites                                      | To do  |
| 9   | Apps everywhere: platform layer, PWA, desktop installers, Android APK (section 11) | To do  |
| 10  | Final hardening: pen-test pass, fuzzing, load test, docs                           | To do  |

### Phase 0: Foundations (1 session). Also: i18n + RTL scaffolding (English, Arabic, French), see DECISIONS.md

- Add vitest + Playwright, oxlint, prettier, `npm run check`. Add `@cloudflare/vitest-pool-workers` tests for auth, rooms and uploads before touching them (characterization tests).
- Split `ChatPane.tsx` (1,709), `SettingsDialog.tsx` (1,564), `AdminPanel.tsx` (1,084), `ChatInfo.tsx`, `Composer.tsx`, `Sidebar.tsx`, `shared/types.ts` (913) into feature folders. Lazy-load Admin, Settings, Call, and the noise-suppressor WASM.
- Remove the 60 s `refreshRooms` poll (`ChatLayout.tsx:214`): push room changes over the existing Lobby socket. Cache room membership in the WebSocket attachment instead of a D1 read per message (`room.ts:531,592,648`).
- Move rate limiting off D1 writes onto in-memory counters in the DO that already handles the request (login keeps a D1 counter only for lockout).
- **Settings engine:** registry, scopes (app, server, category, channel, user, per-device), permission-checked reads/writes, search, presets, JSON import/export, reset, live preview. Gate for every later phase: its catalog sections are fully implemented, nothing partial.
- Gate: no behaviour change; tests green; bundle size baseline recorded.

### Phase 1: Security core (1–2 sessions)

- **Auth:** browser Argon2id (WASM, tuned ~300 ms) derives `authKey` and `wrapKey` from the password; server stores a salted hash of `authKey`, never the password. Session token 32 bytes, stored hashed (already). Passkeys (WebAuthn) as a second factor or sign-in; TOTP and recovery codes stay. Device list and remote sign-out stay.
- **Key hierarchy (if D1=a or b):** per-user identity keypair (X25519 + Ed25519) wrapped by `wrapKey`; per-device keys; per-channel sender keys rotated on member removal; safety-number / key verification screen; recovery phrase.
- **Headers:** remove `style-src 'unsafe-inline'` (hashes/nonces or CSS files only), add Trusted Types, `require-trusted-types-for 'script'`, COEP where compatible, Permissions-Policy that allows `display-capture`, `microphone`, `camera` for self only.
- **Input:** one `validate.ts` schema layer (valibot or zod, whichever is smaller in bundle) on every route; reject unknown fields.
- **SQL guarantee:** a Semgrep rule fails CI on any `prepare(`/`exec(` argument that is not a string literal or a constant from a whitelist module; a test fuzzes every route with SQL metacharacters. Search uses bound `LIKE` with escaped wildcards (already) or FTS5 inside the guild DO.
- **Uploads:** keep magic-byte checks; add decompression-bomb and dimension limits; serve user content from a separate origin or `Content-Disposition` + sandbox CSP; strip EXIF client-side.
- Gate: `security-auditor` + `penetration-tester` on a staging copy; Wycheproof vectors for the crypto wrapper; property tests on key derivation round trips.

### Phase 2: Data layer (2 sessions)

- **Guild DO** (one per server, SQLite, hibernating WebSockets): channels, members, roles, messages (ciphertext), reactions, pins, threads. Replaces per-message D1 writes. A small D1 directory keeps users, server list and invites only.
- **Schema rules for the free plan:** one row per message (+ at most two indexes), reactions stored as a compact blob per message, read state as one row per user per channel updated at most every 10 s, presence never persisted. Budget: ≤ 3 row writes per message ⇒ about 25,000 messages/day at the Relay limit.
- **Media to R2:** client encrypts files in 1–4 MB chunks (AEAD, per-file key wrapped in the message), uploads through the Worker (ops counted, ≤ 800k writes/month), thumbnails are separate tiny objects. Quota and per-user caps enforced in the Guild DO ledger. Retention: auto-delete orphaned chunks on a cron.
- Migration per D4. Export-my-data and delete-my-account (crypto-shred: drop wrapped keys).
- Gate: load test with 30 simulated users for an hour; row-write counter stays under budget.

### Phase 3: Discord structure (2 sessions)

- Servers with name, icon, banner; categories; text channels; voice channels; announcement channels; forum channels (threads as posts); private channels.
- Roles with a permission bitfield (view, send, embed, attach, react, mention-all, manage messages/channels/roles, kick, ban, connect, speak, video, stream, mute/deafen others, priority speaker) and per-channel overrides, evaluated server-side on every action; role order and colours; default `@everyone`.
- Invites: link with expiry/uses, vanity-style short codes; join screening (rules acceptance); member list with grouping by role and live presence from the Lobby DO.
- UI: server rail, channel tree (drag to reorder), member panel, channel header with topic, quick switcher (Ctrl+K), unread/mention badges.
- Friends list and DMs/group DMs keep working inside the same shell.

### Phase 4: Messaging (2 sessions)

Threads, replies, mentions (`@user`, `@role`, `@everyone`, `#channel`), slash-style command palette, markdown + code blocks with syntax highlight (lazy), spoilers, custom server emoji and stickers (R2, tiny), GIF picker via a privacy proxy or none, polls, embeds from sender-side previews, message edit history (encrypted), pins, bookmarks, drafts per channel, scheduled messages, reminders, disappearing messages, view-once media, voice messages, typing indicators over the socket (never stored), read receipts opt-in. Search: local encrypted index in IndexedDB with `from:`, `in:`, `has:`, `before:`, `after:`, `mentions:`.

### Phase 5: Voice channels (2 sessions)

- Cloudflare Realtime SFU session per voice channel; join/leave persistent rooms; speaking indicators from audio levels; server mute/deafen/move; priority speaker; push-to-talk and push-to-mute with global hotkeys in the desktop shell; join/leave sounds.
- **Audio controls:** input and output device pickers (`enumerateDevices`, `setSinkId`); input volume; output volume; per-user volume 0–200 % and per-user mute; echo cancellation, AGC, noise suppression (off / standard / AI, already built); noise gate with sensitivity slider and live meter; mic test and loopback; Opus bitrate 16–128 kbps and "music mode" (stereo, higher bitrate, DTX off, no processing); 8-band EQ and compressor/limiter via Web Audio; optional spatial pan; soundboard with per-server clips (tiny, R2); call quality stats panel (RTT, loss, jitter, bitrate).
- Reconnect, ICE restart, "sleep call" style low-power mode ported from CyberBuns.
- E2E: SFU frame encryption with WebRTC Insertable Streams (SFrame style) keyed from the channel sender key, if D1=a.

### Phase 6: Video and screenshare (2 sessions)

- Camera: device picker, resolution 360p–1080p, fps 15/30/60, background blur/replace (lazy WASM), mirror, brightness/contrast, test preview.
- **Screenshare:** `getDisplayMedia` with window/tab/screen choice, system audio, `contentHint` (motion vs detail), resolutions 720p/1080p/1440p/4K, fps 15/30/60, bitrate cap slider, codec preference (AV1 > VP9 > H.264, with hardware-encoder detection), simulcast/SVC so viewers on weak links get lower layers, viewer-side quality choice, pop-out viewer, picture-in-picture, multi-stream grid and focus mode, stream preview thumbnails.
- 4K reality: a 4K60 stream is 20–35 Mbps up, and each viewer pulls the same from the SFU. Guard rails: a per-month egress meter, a warning before enabling 4K, auto-fallback to 1080p when the meter is high. Table in section 6.
- Gate: manual matrix on Chrome and Firefox, two networks; `performance-engineer` review of CPU use.

### Phase 7: Customization (2 sessions): deliver catalog sections 1, 2, 3, 4, 9 in full and wire sections 5-6 controls built earlier

Everything lives in a settings schema that syncs encrypted across devices.

- **Profile:** display name, username, pronouns, bio (rich, markdown subset), status text and emoji, activity line, avatar, animated avatar (size-capped), banner image or colour, accent colour, profile theme (two colours), badges (server-granted), links, birthday opt-in, per-server nickname/avatar/bio, show/hide online status, "do not disturb" schedule.
- **Appearance:** light/dark/system plus 8 curated themes and a theme builder (accent, surface, text, radius, density, saved presets, import/export as JSON, no custom CSS injection), font family (system/Inter/serif/mono/dyslexia-friendly), font size 12–20 px, line spacing, message layout (cozy / compact / bubbles), avatar size and shape, timestamp format, 12/24 h, reduce motion, high contrast, colour-blind-safe palettes, per-channel wallpapers, sidebar width, emoji size, animated emoji on/off.
- **Text:** message formatting toolbar, markdown shortcuts, auto-emoji, per-server custom emoji, text-to-link rules, spellcheck language, translate-on-demand (local only), keyboard shortcut editor.
- **Notifications:** per server/channel/thread mute and level, @everyone suppression, quiet hours, sounds picker and volume, desktop/push toggles, unread badge style.
- **Privacy:** who can DM, friend requests, read receipts, typing indicator, link-preview toggle, media auto-download rules, screen-reader/accessibility options, data export.

### Phase 8: Moderation and extras (2 sessions): deliver catalog sections 6 (moderation, engagement, data), 7 and 8 in full

Audit log (encrypted on the owner's side where possible), kick/ban/timeout, message reports, slowmode, automod word filter (client-evaluated for E2E channels), role-gated channels, webhooks and a tiny bot API (signed requests, scoped tokens, rate limits), integrations off by default.

### Phase 9: Apps everywhere (2 sessions; see section 11)

PWA install, offline cache for the shell and recent history, Web Push with encrypted payloads (`web-push` VAPID, generic text unless opted in), app lock passcode (exists), desktop wrapper from CyberBuns' Electron shell for global hotkeys and tray, auto-update.

### Phase 10: Final hardening (1–2 sessions)

Third-party-style pen test with `penetration-tester` + `security-auditor` on staging; fuzz parsers (`property-based-testing`); `supply-chain-risk-auditor` on every dependency; secrets scan; CSP report-only soak; backup/export drill; load test; update docs and `relay.md`.

## 5. Security rules the code must satisfy (checked by CI and reviewers)

1. No SQL string is built from request data. Semgrep rule + route-fuzz test.
2. Every route has a schema; unknown fields rejected; sizes capped before parsing.
3. Authorization is checked server-side on every action, per resource, with a test per permission bit.
4. No `innerHTML`, `dangerouslySetInnerHTML`, `eval`, `new Function`; Trusted Types on.
5. Secrets only in `wrangler secret`; none in repo; scan in CI.
6. Constant-time compares for all secrets and hashes; random values from `crypto.getRandomValues` only.
7. Rate limits on every unauthenticated and expensive route.
8. Dependencies pinned, audited, and few (bundle and attack surface).
9. Logs never contain message content, keys, tokens or full IPs.
10. Anything stored is either ciphertext, a hash, or metadata the design says is allowed (list kept in `docs/DATA_MAP.md`, updated per phase).

## 6. Voice and video on the free plan (Cloudflare Realtime SFU: 1,000 GB egress/month, shared with TURN)

| Stream seen by one viewer | About     | GB per viewer-hour | Viewer-hours in 1,000 GB |
| ------------------------- | --------- | ------------------ | ------------------------ |
| Voice, Opus 64 kbps       | 0.06 Mbps | 0.03               | ~30,000                  |
| Camera 720p30             | 2 Mbps    | 0.9                | ~1,100                   |
| Screenshare 1080p60       | 8 Mbps    | 3.6                | ~275                     |
| Screenshare 4K30          | 15 Mbps   | 6.7                | ~150                     |
| Screenshare 4K60          | 25 Mbps   | 11                 | ~90                      |

Estimates, not measurements; measure in Phase 6. 1:1 DM calls and 1:1 screenshares are P2P and cost 0 egress. Relay's share of the pool: 850 GB; CyberBuns: 150 GB.

## 7. Performance budgets (CI fails above these)

Initial JS ≤ 180 KB gzipped (everything else lazy), CSS ≤ 25 KB, first message render ≤ 1.5 s on a mid phone over 4G, no list over 100 items without virtualization, no main-thread task over 50 ms during typing, Worker CPU ≤ 5 ms median per request (limit 10 ms), WebSocket message handling ≤ 3 row writes.

## 8. Free-plan ceilings (so you know when to pay)

At ~25k messages/day the DO row-write budget (85k) is the limit, not storage. Roughly 30 active friends fit. Past that, the first thing to buy is Workers Paid ($5/month, 10M requests and much higher DO limits). Plan has a "usage" page in the admin panel that shows today's requests, rows written and egress so you see it coming.

## 9. Residual risks (stated plainly)

Browser or device compromise exposes keys on that device. Metadata (who talks to whom, when, sizes) is visible to the server. Cloudflare itself is trusted for availability. A malicious server update could ship hostile JavaScript; mitigated only by signed releases and the desktop app pinning hashes (Phase 9/10). No ratchet means no forward secrecy per message beyond sender-key rotation (rotate on every member change and weekly).

## 10. Tooling to use (already in `~/Anas/Claude`, linked in this project)

Skills: impeccable, ui-ux-pro-max, web-design-guidelines, react-best-practices, composition-patterns, frontend-design, frontend-ui-engineering, accessibility-engineering, performance-optimization, security-and-hardening, semgrep, differential-review, sharp-edges, supply-chain-risk-auditor, property-based-testing, wycheproof, workers-best-practices, durable-objects, wrangler, workers-profiling, web-perf, test-driven-development, planning-and-task-breakdown, spec-driven-development, mp-to-spec, mp-tdd, mp-improve-codebase-architecture, code-simplification, verification-before-completion.
Agents: cf-free-tier-auditor, code-slop-reviewer, ui-slop-reviewer, security-auditor, penetration-tester, accessibility-tester, performance-engineer, architect-reviewer, websocket-engineer, ui-designer, frontend-developer, backend-developer, test-automator.

## 11. Real apps everywhere (the web version is the test bed)

Goal from Anas: this becomes a real app that works on every device, and he can just send it to friends. One codebase, several wrappers; the web build stays the source of truth, so everything built for the web must already be app-ready.

| Platform                     | How                                                                                        | How a friend gets it                                                                                                                    | Cost                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Any phone/computer (instant) | Installable PWA                                                                            | Send the link, tap "Install" / "Add to Home Screen"                                                                                     | Free                                                                                               |
| Windows, macOS, Linux        | Desktop app (Electron shell, bundles the built web app; tray, global hotkeys, auto-update) | Send an installer file or a download link; auto-updates after                                                                           | Free (unsigned installers show a "unknown publisher" warning; code signing costs money, ask first) |
| Android                      | Capacitor wrapper around the same build (native push, background audio, share sheet)       | Send the APK file (sideload)                                                                                                            | Free; Play Store is $25 once, optional                                                             |
| iPhone/iPad                  | Capacitor wrapper, or the PWA                                                              | PWA: link + Add to Home Screen (push works on iOS 16.4+ when installed). Real App Store/TestFlight app needs an Apple developer account | $99/year, ask before buying; PWA is free                                                           |

Rules so it truly works everywhere:

1. **App-ready web code from Phase 0:** responsive down to 360 px, touch targets, safe-area insets, no hover-only actions, offline shell, no `window.open` popups, keyboard and gamepad-free.
2. **A platform layer** (`src/platform/`): one interface for notifications, push, file picking, share, haptics, background audio, wake lock, global hotkeys, screen capture source, auto-launch, secure storage. Web, Electron and Capacitor each implement it. Features call the interface, never the browser API directly.
3. **Bundled, not remote:** native and desktop apps ship the built web files inside the app (not "load the website"), so a hacked server cannot swap in hostile code; updates are signed releases.
4. **Secure storage:** keys use the OS keystore where available (Android Keystore, iOS Keychain, Windows DPAPI via Electron safeStorage), WebCrypto non-extractable keys on the web.
5. **Push:** Web Push (VAPID) for PWA/desktop, FCM for Android; payloads are encrypted; generic text by default.
6. **Calls and screenshare per platform:** phone browsers mostly cannot capture the screen, so phones capture through the native wrappers (section 11.1); every phone can watch shares, camera and voice. Desktop gets full 4K capture and global push-to-talk. Document the matrix in the settings so people know why.
7. **One version number and one release script** builds PWA, desktop installers and the Android APK from the same commit; changelog in the app.
8. **Distribution page:** a tiny static "Get the app" page on the same Worker that detects the device and shows the right button (install PWA, download installer, download APK), plus a QR code. Not a requirement for the apps to run.
9. **Updates:** PWA updates silently with a "new version" toast; desktop auto-updates; APK shows an in-app "update available" with a download link.

Scope per DECISIONS.md: Android APK and Windows installer are the targets; macOS/Linux/iPhone-native are not built. Phases: build the platform layer and PWA shell in the app-shell phase (Relay Phase 9, CyberBuns Phase 8); desktop installers and the Android APK come right after; iOS app only if you decide to pay Apple. Each wrapper is gated by the same security and performance checks, plus a manual run on a real device.

### 11.1 Screenshare on every phone (checked against MDN browser-compat-data, 2026-12-21)

Browsers: `getDisplayMedia` is **not supported in Chrome Android or Firefox Android**, and only in **Safari on iOS 27 and later**. So a plain web page cannot share a phone screen everywhere. The native wrappers can:

| Phone                                          | Method                                                                                                                                                                                                        | Limits                                                                                                                                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Android (APK, Capacitor + small native plugin) | Android `MediaProjection` API captures the screen, fed into the same WebRTC pipeline; foreground service with a notification while sharing; optional playback-audio capture (Android 10+, apps that allow it) | Free to build and send as an APK. Quality capped by phone encoder: default 720p30, up to 1080p30 on strong phones; battery and heat warnings; the user must accept the system capture prompt every time |
| iPhone/iPad, iOS 27+                           | Safari/PWA `getDisplayMedia`, if it works in the installed PWA (to be tested on a real device in the phase)                                                                                                   | Browser-style limits; no system audio                                                                                                                                                                   |
| iPhone/iPad, older iOS                         | Native app with a ReplayKit Broadcast Upload Extension (system-wide screen capture)                                                                                                                           | Needs the Apple developer account ($99/year, ask first). The extension has a small memory limit, so about 720p, 15–30 fps; the user starts it from the system broadcast picker                          |

Design: the platform layer has a `screenCapture()` capability with three backends (web, Android MediaProjection, iOS ReplayKit) that all return a `MediaStream`; the call UI doesn't care which one. Settings: mobile share quality (480p/720p/1080p), fps 10/15/30, bitrate cap, "pause when screen off", "stop on low battery", "share audio" where supported. Viewing a share works on every phone already (it is just video). A device that can't capture shows the share button greyed out with a one-line reason, never a broken button.
Order: Android MediaProjection (the target). iOS 27 web check only as a bonus; ReplayKit is dropped (no Apple account).
