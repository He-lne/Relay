# Relay: project context (read this first, nothing else until needed)

Telegram-style real-time chat. Live: https://relay-chat.bunbunchat.workers.dev
Repo: github.com/Anas2103/Relay (public). Local: ~/Anas/Projects/Relay. Cloned 2026-12-21.
Runs entirely on Cloudflare free tier.

## Stack

React 19 + TypeScript + Tailwind v4 + Vite (client in `src/`), Cloudflare Worker (`worker/`),
D1 (SQLite) for users/rooms/messages, two Durable Objects: `ChatRoom` (one per conversation:
live sockets + that chat's media in its own SQLite) and `Lobby` (one global: presence, sidebar events).
Shared types/password rules in `shared/`. Config: `wrangler.jsonc` (D1 id inside, not secret; cron every 15 min
expires disappearing messages).

## Layout

- `worker/index.ts` router + security headers; `auth.ts` sessions/rate limits; `security.ts` 2FA, devices, login;
  `rooms.ts` DMs/history/media/sockets; `room.ts` ChatRoom DO; `lobby.ts` Lobby DO; `features.ts` groups, invites,
  pins, stars, previews, expiry; `secret.ts` E2E secret chats; `moderation.ts` reports/bans; `admin.ts` admin+owner
  API; `account.ts`, `users.ts`, `media.ts`, `push.ts`, `messages.ts`, `validate.ts`, `http.ts`, `env.ts`.
- Phase 2 backend: `worker/guild.ts` (Guild DO: channels, ciphertext messages, reactions, read state, media ledger, WS), `guilds.ts` routes, `usage.ts` meter; tests `worker/__tests__/guild*.test.ts`. Migrations 0013-0014.
- `src/App.tsx` entry; `src/components/` 27 UI files (ChatLayout, ChatPane, Composer, MessageBubble, Sidebar,
  CallScreen, SettingsDialog, AdminPanel...); `src/lib/` api, calls (WebRTC), e2e (WebCrypto), media, theme, pwa...
- `migrations/0001..0009*.sql` D1 schema (apply in order; add new as 0010+). `public/` PWA assets, sw.js, _headers.

## Commands

`npm install` · `npm run db:migrate:local` · `npm run dev` (localhost:5173) · `npm run typecheck` · `npm run build`
· `npm run db:migrate:remote` · `npm run deploy` (builds + wrangler deploy). Needs `npx wrangler login`.
Optional secrets via `wrangler secret put`: TURN_KEY_ID, TURN_KEY_API_TOKEN, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.
Make owner: `wrangler d1 execute relay-chat-db --remote --command "UPDATE users SET role='admin', super_admin=1 WHERE username='X'"`.

## Key design rules (do not break)

- Worker authenticates and checks room membership BEFORE forwarding to any Durable Object; 404 not 403 on no access.
- No endpoint, for any role, returns message content to admins. Secret chats are ciphertext only; server refuses
  plaintext there and ciphertext in normal chats. Private key non-extractable.
- Same-origin only (assertSameOrigin on writes + WS upgrades), strict CSP/HSTS headers, parameterized SQL only.
- Session tokens stored hashed; PBKDF2 100k passwords; uploads typed by magic bytes.

## Status / next

Phases 0-2 done (tests, settings engine, i18n, Argon2id login v2, passkeys, key hierarchy, strict CSP; Guild DO + R2 encrypted media + usage meter, no client UI yet). Next: Phase 3 (docs/PROGRESS.md).

## Claude skills (linked in .claude/skills from ~/Anas/Claude)

UI: impeccable, ui-ux-pro-max, web-design-guidelines, react-best-practices, composition-patterns, frontend-design, design-review.
Logic: workers-best-practices, durable-objects, wrangler, workers-profiling, web-perf, test-driven-development, systematic-debugging, complexity-killer.
Process: writing-plans, review, qa, webapp-testing, verification-before-completion, careful, ship.
Workflow: `/plan <task>` first, approve, then build. Agents: cf-free-tier-auditor, ui-slop-reviewer, code-slop-reviewer. Free-plan limits: ~/Anas/Claude/references/cf-free-tier.md (shared by both apps).

## Master plan

Full improvement plan: `docs/MASTER_PLAN.md` (Discord-class, encrypted, SFU voice/4K screenshare). Do the first phase not marked Done; run `/plan` first. Decisions are answered in `docs/DECISIONS.md`. Old data is wiped only at first deploy, after confirming with Anas.
Options catalog (every setting, by role): `docs/OPTIONS_CATALOG.md`. Every feature must add its settings registry entries.
Node (installed 2026-12-21, deps done): run commands as `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c <cmd>` (no system changes).
Phase 3 DONE: guild client lib src/lib/guilds, UI src/components/guilds (lazy via Sidebar new-chat > Servers; ?guild-join=code), strings src/i18n/guilds/_, e2e/guilds.spec.ts. dialogs.tsx should be split lazily in Phase 10. Phase 4 DONE: markdown/mentions/replies/pins/search/drafts/slow mode in src/lib/guilds + src/components/guilds (pins lazy; search index and drafts local). Parallel agents collide in src/components/guilds: run reviewers one at a time.
Phase 5 DONE (unverified against the real SFU, see docs/BLOCKED.md): worker/{realtime,guild-voice,guilds-voice}.ts (seats, HMAC session token, same-channel pull checks, egress meter/caps), client src/lib/voice/_, VoiceBar/VoiceParticipants in src/components/guilds. Voice is encrypted in transit only. Main 464.7 kB. Phase 6 SERVER done (client pending): worker/guild-voice.ts (descriptors `voice_media`, active pulls `voice_pull`, split meter: video stops at 80 %, voice at 100 %, 60 s tick while video, `voice-egress`), guilds-voice.ts (pull/close routed to the Guild), HttpError `code`. Tests worker/**tests**/voice-video.test.ts. Main 464.7 kB.
Phase 6 CLIENT done (unverified against real SFU/cameras, docs/BLOCKED.md): src/lib/voice/{videoConfig (pure), videoStore (camera, share, watch; hooks into voiceStore via voiceHooks/voiceCore), sfuClient (publish/unpublish, setVideos, rate reports), cameraFilter}, components VideoGrid/VideoTile/CameraPanel (+VoiceBar buttons), strings guilds/video.*, 12 registry entries. ApiError now has `code`. Main 464.9 kB.
Phase 6 security review done (docs/SECURITY_NOTES.md): rate-report clamp, majority framing guard, ambiguous mid binding, deafen/mute close pulls.
Update this file at the end of each session.
