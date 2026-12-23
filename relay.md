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

Phases 0-10 DONE (Phase 10 = final hardening, docs/PHASE10_FINDINGS.md). DEPLOYED 2026-12-21 at https://relay-chat.bunbunchat.workers.dev (new D1 id in wrangler.jsonc; backup + PEPPER.txt + vapid.txt in ~/Anas/Projects/Relay-backup, outside the repo). Redeploy = `npm run deploy` (ask first, auto mode blocks it). Open items: docs/BLOCKED.md. Wishlist vs Discord/Telegram: docs/GAPS.md.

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
Phases 5-9 DONE: voice/video/screenshare (worker/{realtime,guild-voice,guilds-voice}.ts, src/lib/voice, per-stream egress meter, unverified against the real SFU), profiles/themes/notify, moderation/automod/webhooks/bots (docs/BOT_API.md), PWA push + offline (public/sw.js, worker/{push,webpush-crypto,guild-push}.ts, src/lib/offline). Size gate = initial JS 520/155.5 kB. Migrations 0001-0022 applied remotely (0022 on 2026-12-23, after a D1 export to Relay-backup).
2026-12-22: server rich messages (`<rx:..>` envelope: polls via reactions, stickers, sealed pictures/GIFs, view once, server-side ttl), live banners (shared/banner.ts), local wallpapers (src/lib/wallpaperLocal.ts), simplified Appearance. See docs/DECISIONS.md. Phase 10: tests in worker/**tests**/{pentest,fuzz}, src/lib/**tests**/fuzz; e2e/a12-audit is opt-in (A12=1). Secrets: PEPPER required (local: scripts/dev-vars.mjs makes .dev.vars). Docs: README, ARCHITECTURE, SECURITY, DATA_MAP, DEPLOY, MANUAL_TESTS.
2026-12-23 session: profile look (shared/profileLook.ts, users.profile_look, src/components/look/*, settings/LookEditor lazy, share code RLK1-), design kit (src/components/kit.tsx + tokens in index.css, not yet adopted everywhere), server shell uses accent not sky, RTL/i18n fixes, logic fixes (docs/LOGIC_AUDIT.md: 70 findings, ~10 fixed with tests, rest Open). UI evidence: docs/UI_REVIEW.md, docs/ui-before, docs/ui-after (opt-in collector e2e/ui-review.spec.ts, UIR=1). Keep App.tsx from statically importing settingsStore (registry = 35 kB of the budget).
Update this file at the end of each session.
