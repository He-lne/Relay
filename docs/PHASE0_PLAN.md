# Phase 0 plan: Foundations (no behaviour change)

Node for every command: `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c <cmd>` (call it `N` below).
Website only. No Android/Windows work. No deploy, no deletes, no purchases.

## Goal

Safety net first (tests + tooling), then restructure, then cut D1 load, then the settings engine and i18n scaffolding. Users see the same app.

## Steps (each is test-first; commit after each green step)

1. **Tooling + `npm run check`.** Add vitest, oxlint, prettier, `@cloudflare/vitest-pool-workers`, Playwright. `check` = format:check, oxlint, typecheck, vitest, build, plus a bundle-size report (baseline 496 kB / 146 kB gzip recorded in `docs/BASELINE.md`). Verify: `N npm run check` passes on the untouched code.
2. **Characterization tests (worker).** Pin today's behaviour in `worker/__tests__/`: register/login/logout/session, lockout, 2FA challenge, room create/DM/accept, send message (members only, 404 for non-members), upload magic bytes, admin cannot read message content, same-origin rejection. Verify: tests pass on current code, then fail if a guard is removed (spot check 3).
3. **Characterization tests (client).** Vitest for `shared/password.ts`, `src/lib/format.ts`, `e2e.ts` round trip, `richText`. Playwright smoke: sign up, DM, send, open settings at 1440 px and 390 px, light and dark.
4. **Split giants into feature folders, pure moves first.** `ChatPane` (1709), `SettingsDialog` (1564), `AdminPanel` (1084), `ChatInfo` (962), `Composer` (822), `Sidebar` (833), `shared/types.ts` (913, split by domain, re-export from `shared/index`). One file per commit, tests green between each. Verify: no diff in rendered output (Playwright screenshots), typecheck.
5. **Lazy loading.** `React.lazy` for AdminPanel, SettingsDialog, CallScreen; dynamic import of the noise-suppressor WASM. Verify: main bundle smaller than baseline, size recorded.
6. **Kill the 60 s poll.** The Lobby already sends `rooms-changed` (used in features.ts/rooms.ts). Make `ChatLayout` refresh only on that event and on socket reconnect, drop `setInterval(refreshRooms, 60_000)` at `ChatLayout.tsx:214`. Test: fake Lobby event triggers one fetch; no timer fetches.
7. **Cache per-send lookups in the ChatRoom DO** (`room.ts:331,531,592,648`). A send does about 4 uncached D1 reads today (block check for DMs, rules + last-sent query, reply-exists, member/DND list). Cache members, roles, admins_only, slow mode, block state, mute and DND state, and a per-user `last_sent` seeded from D1 on load. Invalidate through a new `members-changed` DO RPC called from the ~19 membership, room, block and settings write sites (existing `removeMember`/`setAccepted` RPCs at admin.ts:644, features.ts:236, rooms.ts:468, secret.ts:141/216 are the pattern). Admin ban and delete-account fan out to many rooms, so batch them. Add a ~60 s TTL backstop; DND changes also invalidate. Tests: removed member cannot send on an open socket, slow mode and admins-only enforced, block/mute/DND respected, one test per invalidation site.
8. **Rate limits: keep per user, minimal change.** Message sends already use in-memory `takeToken`. Only `upload:`, `forward:`, `preview:`, `search:` write D1 on room routes, so the saving is a few writes a day, and per-room counters would loosen per-user limits. Leave them on D1; auth routes stay on D1. (Proposal: drop this step. Your call at the go.)
9. **Settings engine.** `shared/settings/registry.ts` (key, type, default, range, scope, permission, sync, label key), scope resolver, permission-checked read/write API (one sealed blob per user, debounced 2 s), search, presets, JSON import/export, reset (option/section/all), live preview hook. UI: one generic Settings page generated from the registry, mounted beside the old dialog (old dialog migrates later phases). Phase 0 registers only existing settings (theme, presence, notifications that exist today). Tests: scope precedence, permission denial, import rejects unknown keys, round trip.
10. **i18n + RTL scaffold.** `src/i18n/` with `en`, `ar`, `fr` strings files, `t()` hook, locale-aware date/number, `dir` set on `<html>`, bidi isolation for message text, Arabic font. Convert Tailwind classes in the new settings page and shell to logical properties (`ms-`, `ps-`, `start-`). A test fails when a key exists in one language but not the others.
11. **App-ready basics.** Safe-area insets, 360 px layout check, touch targets in the shell. No platform layer yet (Phase 9).
12. **Gates (plan section 3).** `npm run check`; Playwright 1440/390, light/dark; `code-slop-reviewer`, `ui-slop-reviewer`, `impeccable` critique, `web-design-guidelines`, `accessibility-tester`; `semgrep`, `differential-review`, `sharp-edges`, `security-auditor`, `/security-review`; `performance-engineer` + `cf-free-tier-auditor` on the real code; `verification-before-completion`. Fix, never waive.
13. **Wrap-up.** Local commits only (no push, no deploy). Update `relay.md` and the phase table.

Parallel subagents (separate files only): `test-automator` for steps 2-3, `frontend-developer` for 4-5, `backend-developer` + `websocket-engineer` for 6-8, `ui-designer` for 9 UI and 10.

## Free-tier cost (Relay column, 2-30 users)

- Poll removal: 1 fetch/min/open tab gone (about 1,440 Worker requests and 1,440 D1 reads per tab per day saved).
- Send cache: saves about 4 D1 reads per sent message; adds one DO request per membership/DND change (small).
- Rate limits: essentially no saving (see step 8), so left as is.
- Settings: 1 write per change, debounced; sealed blob per user.
- Tests run locally, cost nothing. No new bindings, no new DOs.

## Risks

- Cached membership going stale (mitigation: explicit invalidation + test with removal on a live socket).
- Cache invalidation missed at one of ~19 write sites (mitigation: 60 s TTL backstop, one test per site).
- Big file splits can hide regressions (mitigation: step 3 screenshots before step 4).
- The `@cloudflare/vitest-pool-workers` version must match vite 8 / wrangler 4; if not, fall back to Miniflare directly.
- Plan assumes the TypeScript 7 / Vite 8 toolchain in package.json works with oxlint and vitest; checked in step 1 first.

## Not in Phase 0

Argon2id, passkeys, key hierarchy, schema/Guild DO, R2, any new feature, any deploy.
