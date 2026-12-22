# Phase 10 plan: final hardening

Rules for this phase: nothing is deployed, wiped, migrated remotely or logged in to Cloudflare by us. Every remote command in section 8 is for Anas to run by hand. Read-only audits (R) run in parallel; fixes (F) run one at a time per area, because parallel agents collide in `src/components/guilds` and `worker/`. Node: `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c <cmd>`. Every step ends with `npm run check`; e2e with `E2E_PORT` and `--workers=1`.

## 1. Deferred and open items, classified

Classes: FIX = fix now in code. DOC = accept, state in SECURITY.md / UI. REAL = needs real services or devices (section 9 or first deploy).

### Highest risk (security or data)

| #   | Item                                                                                                                  | Source                     | Class      | Plan                                                                                                                                                                                  |
| --- | --------------------------------------------------------------------------------------------------------------------- | -------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Pepper is not a Worker secret; RP_ID/ORIGIN not env vars                                                              | DECISIONS Phase 1          | FIX        | `PEPPER` secret read from env, fail closed if missing in prod; `RP_ID`/`ORIGIN` vars (value known only at deploy: code reads env, README says set them). Test with and without.       |
| 2   | TOTP secret stored unencrypted; 2FA attempt counter not atomic; passkey cap; re-auth to delete passkeys               | DECISIONS Phase 1          | FIX        | Encrypt TOTP with a key derived from the pepper secret (HKDF), atomic `UPDATE ... WHERE attempts<N`, cap 10 passkeys, require password or passkey assertion to delete one.            |
| 3   | Passcode lock vs plaintext search index and drafts at rest                                                            | SECURITY Phase 4           | FIX        | Seal index and drafts with the same passcode-derived AES-GCM key the offline cache already uses (C8). With no passcode: DOC (plaintext in IndexedDB, wiped on logout).                |
| 4   | Legacy epoch (no key check) can be seal-poisoned by a keyless member                                                  | SECURITY Phase 8 (d)       | FIX        | Force a rotation to a checked epoch on first manager load of a legacy channel; `rotate_pending=1` in a migration-free way (Guild DO startup sweep). DOC the window until then.        |
| 5   | In-memory limits reset on DO hibernation (bulk delete, mod limiter, automod rate, interact 5/10 s, interaction table) | SECURITY Phase 8 (b)       | FIX        | Move limiters to DO storage (one row per key, window start + count) or accept: bulk delete and mod limiter to storage; interact table stays memory (404 on eviction, DOC).            |
| 6   | Webhook display-name impersonation: no fold, no bidi/zero-width strip                                                 | SECURITY Phase 8 (a)       | FIX        | Apply `foldName` + strip bidi/zero-width/control at create and at render; reject names that fold to a member name or "system". Badge stays.                                           |
| 7   | `foldName` cannot tell capital I from lowercase l                                                                     | SECURITY Phase 7 (b)       | FIX        | Fold I, l, 1,                                                                                                                                                                         | to one class for collision checks only. |
| 8   | Nickname vs display-name collision after later display-name change                                                    | SECURITY Phase 7 (a)       | FIX        | Re-check on display-name change (one query).                                                                                                                                          |
| 9   | Blocked user's pronouns, status and banner still in members payload                                                   | SECURITY Phase 7 (c)       | FIX        | Strip in the members mapper when a block exists either way.                                                                                                                           |
| 10  | Already-subscribed SFU audio/video survives mute, kick, timeout, lost `speak`                                         | SECURITY Phase 5, 8        | DOC + FIX  | Record mids from pull answers and force-close on revoke (depends on real answer shape, so code behind a flag, verify on first deploy: REAL).                                          |
| 11  | No per-viewer daily video quota; unbound pull may double-subscribe                                                    | SECURITY Phase 6 (a)(b)    | DOC / REAL | Verify answer shape first, then decide quota.                                                                                                                                         |
| 12  | Modified client can declare low bitrate and send more                                                                 | SECURITY Phase 6           | DOC        | Rate-report quorum is the mitigation; no API to cap.                                                                                                                                  |
| 13  | Guild decides "mention" for `@everyone`/roles, so a muted server still pushes                                         | SECURITY Phase 9 (a)       | FIX        | Honour "suppress @everyone/roles" prefs server-side (flag already in prefs mirror: add field).                                                                                        |
| 14  | Device with five 403s deleted (push storm drops devices)                                                              | SECURITY Phase 9 (d)       | FIX        | Require 403s on distinct days, or 10 within 24 h.                                                                                                                                     |
| 15  | Push counters per-isolate approximate; dedupe window 50                                                               | SECURITY Phase 9 (b)(c)    | DOC        | Counters are advisory.                                                                                                                                                                |
| 16  | Mod cannot lift timeout of a user who left; reports of deleted channel vanish; `defangMentions` cosmetic              | SECURITY Phase 8 (c)(e)(f) | DOC        | Bounded (28 days), by design.                                                                                                                                                         |
| 17  | Invite expiry cleanup missing (expired rows stay)                                                                     | BLOCKED 8f/8g              | FIX        | Sweep in the existing 15-minute cron, `DELETE ... LIMIT`.                                                                                                                             |
| 18  | `wasm-unsafe-eval` in CSP; JPEG marker edge cases; `npm audit signatures`                                             | DECISIONS Phase 1          | FIX (try)  | Drop `wasm-unsafe-eval` if only the noise suppressor needs it (feature-flag it behind a nonce-free blob worker or accept: DOC). JPEG: fuzz target (section 4). Signatures: section 5. |
| 19  | Rotation/membership: unused SFU session after failed join; token valid 2 h after leave                                | SECURITY Phase 5           | DOC        | Rate limited; token only authorises the same channel.                                                                                                                                 |
| 20  | Cache headers for `sw.js`, `version.json`, `/assets/*` not asserted in `headers.test.ts`                              | DECISIONS Phase 9          | FIX        | Move into `shared/securityHeaders.ts` plus a test.                                                                                                                                    |
| 21  | Owner can read plaintext of non-secret 1:1 chats (legacy)                                                             | PROGRESS Phase 0           | DOC / FIX  | Confirm Phase 2 removed it with a route test; if still true, state it in SECURITY.md. First deploy wipes old data anyway.                                                             |

### UI, a11y, bundle

| #   | Item                                                                                            | Class          | Plan                                                                                                                               |
| --- | ----------------------------------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 22  | `dialogs.tsx` is 55 kB of the 77 kB GuildShell chunk                                            | FIX            | Split per dialog with `React.lazy`; keep initial JS within 520/155 kB (`npm run size`).                                            |
| 23  | Gradient banner contrast not judged                                                             | FIX            | Compute contrast against the darkest/lightest stop; auto-pick overlay scrim; add to `e2e/a11y.ts`.                                 |
| 24  | ~60 light-mode `text-zinc-400` usages fail AA                                                   | FIX            | Replace with a `text-muted` token; grep-based test forbids the raw class outside an allowlist.                                     |
| 25  | English literals in ChatLayout, CallScreen, ChatInfo, admin, older components                   | FIX            | Extract to `src/i18n` packs en/ar/fr; test that no JSX string literal with letters exists in those files (lint rule or grep test). |
| 26  | Arabic empty-pane text not translated or not RTL-checked                                        | FIX            | Same pass as 25, plus an e2e RTL screenshot assertion.                                                                             |
| 27  | Member-panel and chat toolbar a11y not audited                                                  | FIX            | Extend `e2e/a11y.ts`.                                                                                                              |
| 28  | No real screen-reader pass                                                                      | REAL           | Manual checklist (section 9).                                                                                                      |
| 29  | `registryBehaviour.test.ts` only proves each key is read somewhere                              | FIX (optional) | Per-key table: key, reader file, behaviour test id; test fails on a key with no row. Cut line if time is short.                    |
| 30  | Admin usage page lacks `pushSent/pushDropped/pushDead`                                          | FIX            | Add three rows to the admin usage UI (en/ar/fr).                                                                                   |
| 31  | Open registry entries `jumpToFirstUnread`, `confirmModActions`, `commandPickerEnabled`          | FIX            | Wire or remove each; no dead settings.                                                                                             |
| 32  | Guild voice does not defer SW updates                                                           | FIX            | Reuse the 1:1 call guard in `swUpdate.ts` via a shared `isInCall()`.                                                               |
| 33  | Cold start offline lands on sign-in; reactions not cached; reconnect refetches first page (R10) | DOC            | Intentional (see DECISIONS C8, R10).                                                                                               |
| 34  | Manifest `screenshots`, `share_target`, servers shortcut                                        | DOC            | Post-launch.                                                                                                                       |

### Deferred features (not built, document only)

Phase 4 extras (stickers, GIFs, server polls, link embeds, scheduled messages, reminders, disappearing/view-once, custom emoji, syntax highlighting), Phase 7 extras (custom fonts, scheduled themes, wallpapers, saved replies, translate, shortcut editor, animated avatars), E2E voice (SFrame), background blur, simulcast, outbound webhooks, bot message reading, Android APK, Windows installer. Class DOC: listed once in README "Not included" and in BLOCKED.md. None gets a half-built setting.

### Needs real services (cannot close here)

SFU methods and response shapes (`worker/realtime.ts`: `sessions/new`, `tracks/new`, `renegotiate`, `tracks/close` with `force`), egress numbers, TURN, camera/getDisplayMedia, two-network matrix, real push delivery and 410 handling, push CPU per message at 25 devices (`PUSH_FANOUT_CAP`), gateway wall time for bots, install/update flow on devices, screen readers. All go to the manual checklist in section 9.

## 2. Order of work

1. Parallel read-only audits (A1-A8, sections 3-7 below). Each writes findings to its own scratch list, not to files in the repo; a single agent merges them into SECURITY_NOTES "Phase 10 review".
2. Sequential fixes in risk order: F1 secrets/auth (items 1, 2, 18), F2 Guild DO (4, 5, 13, 14, 17), F3 identity (6-9), F4 client privacy (3), F5 SFU revoke behind flag (10), F6 UI/a11y/i18n (22-27, 29-32), F7 headers (20, 18 CSP).
3. Docs (section 8), then re-run all audits that found something (regression), then final gate (section 10).

## 3. Pen-test plan (read-only agents write tests, run against local workerd)

Tests live in `worker/__tests__/pentest/*.test.ts`; failures found become fixes.

- A1 Auth: login v2 timing (constant-time compare, identical error for unknown user), lockout and rate limits per IP and per account, session fixation, token hashing, logout everywhere, 2FA brute force (parallel attempts hit the atomic counter), passkey replay and wrong RP_ID, password reset/recovery paths, `assertSameOrigin` on every write and WS upgrade (missing, `null`, sibling-subdomain Origin).
- A2 Permissions matrix fuzz: generate every (role, override, route, action) combination from `shared/permissions` and the route table; assert the expected 200/403/404 from a table derived independently of the handler. 404-not-403 on no access. One case per permission bit. Include IDOR: swap guild/channel/message/invite/webhook/device ids between two users; admin and owner endpoints never return message content.
- A3 Rate limits: every unauthenticated and expensive route listed in a table with its limit; test burst, window rollover, and that DO hibernation does not reset storage-backed limiters (after F2). Check limiter keys cannot be bypassed by header spoofing (`X-Forwarded-For`, `CF-Connecting-IP` handling).
- A4 Upload/media: magic-byte typing vs claimed type, polyglots, oversize, chunk reorder/duplicate/skip, cross-channel chunk reuse, R2 key traversal (`../`, unicode, very long), range requests, download of another guild's media id, quota and usage-meter bypass.
- A5 WebSocket abuse: oversize frames, binary vs text, malformed JSON, unknown opcodes, flood (rate cap and close code), many sockets per user, reconnect storm, subscribe to a channel without `view`, frames after kick/ban/timeout (socket closed), slow reader (backpressure), upgrade without Origin.
- A6 Bots/webhooks: token in URL vs header, constant-time compare, replay, SSRF (no outbound fetch exists: assert), name impersonation fold, mention injection, payload size and field rejection, interaction expiry.
- A7 Injection/XSS: route-fuzz that no SQL is built from request data (Semgrep `.semgrep/` plus a grep test), markdown renderer with hostile input (`javascript:` links, nested emphasis blowup, 1 MB single line, RTL override, zero-width), `dangerouslySetInnerHTML`/`innerHTML`/`eval` absent, Trusted Types policy `relay` is the only one.
- A8 Crypto review: nonce reuse in AES-GCM chunking, HKDF info strings unique, key rotation epochs, sealed-key signature checks, TOFU pin changes surface a warning, push RFC 8291 golden vector still passes, `crypto.getRandomValues` only (grep `Math.random`).

## 4. Fuzz targets (property-based, `fast-check` dev dependency only if the licence and audit pass; otherwise a small seeded generator in tests)

Parsers and codecs, each with a property: never throws uncaught, output bounded, round-trip holds.

1. Markdown parser and mention parser (`src/lib/guilds`): no catastrophic backtracking (time bound), render output contains no unsafe nodes.
2. Message and settings schema validators (`worker/validate.ts`, `shared/`): unknown fields rejected, sizes capped before parsing, prototype-pollution keys (`__proto__`, `constructor`) rejected.
3. Magic-byte file typer and JPEG marker walker: random and truncated buffers.
4. Web Push encryption (RFC 8188 record) and padding: decrypt(encrypt(x)) = x, length class.
5. Chunked media framing: reorder/truncate never yields plaintext or a crash.
6. Permission bit evaluator: overrides order is deterministic; deny beats allow per documented rule; owner/admin invariants.
7. Invite codes, base64url helpers, `foldName`, slug/username normalisation.
8. Bot interaction payloads and slash-command option parsing.
9. Search index tokenizer and settings import/export JSON.

## 5. Supply-chain audit

Read-only agent (reads `.claude/agents/supply-chain-risk-auditor.md` if present). Steps:

1. `npm ci --ignore-scripts` in a scratch copy; `npm audit --omit=dev` and full `npm audit`; record each advisory with reachability (does Relay call the vulnerable code).
2. `npm audit signatures` (closes DECISIONS deferral). Needs network; if unavailable, mark REAL.
3. Lockfile review: all versions pinned (no `^`/`~` in `package.json` for prod deps; `@sapphi-red/web-noise-suppressor` currently `^`), `integrity` present for every entry, no git or tarball URLs, no `resolved` hosts other than registry.npmjs.org, no `postinstall`/`install` scripts (`npm query ':attr(scripts, [install])'`).
4. Licences: `npx license-checker --production --summary`; flag GPL/AGPL/unknown for a public repo. Record in README "Third party".
5. Count and justify each runtime dependency (target: few); note typosquat check by name and weekly downloads; remove any unused (`knip` or `depcheck`).
6. Ship-time: `dist/` contains no source maps with sources (or documented), no `.env`, no test fixtures.
7. Pin CI action versions by SHA when CI is added (no `.github` exists yet: add a minimal workflow running `npm run check` plus gitleaks and audit; optional, DOC if skipped).

## 6. Secrets scan (git history, read-only)

- `gitleaks detect --redact --log-opts="--all"` and `trufflehog git file://. --only-verified` via nix shell. The repo is public: treat any hit as compromised and rotate.
- Manual greps across all history: `git log -p --all -S` for `BEGIN PRIVATE KEY`, `VAPID_PRIVATE`, `REALTIME_APP_SECRET`, `TURN_KEY_API_TOKEN`, `PEPPER`, `Bearer `, `sk_`, `.dev.vars`, `.env`.
- Confirm `.gitignore` covers `.dev.vars`, `.env*`, `dist`, `test-results`, `.wrangler`. `wrangler.jsonc` holds only the D1 id (not secret).
- Check test fixtures use fake keys; check `dist/` and `test-results/` contain no tokens; logs never contain message content, keys, tokens or full IPs (grep `console.` in `worker/`).
- Output: pass/fail list in SECURITY_NOTES; if a secret is found, rewrite is NOT done by us (public repo): list it, tell Anas to rotate.

## 7. CSP soak, Trusted Types, load test

CSP and Trusted Types (header is already enforcing in `public/_headers`, with `require-trusted-types-for 'script'; trusted-types relay`):

- Add `Content-Security-Policy-Report-Only` with the same policy plus `report-uri /api/csp-report` (rate limited, size capped, logs only directive, blocked host class, no URL query). Soak: run the full e2e and the manual checklist through it; zero reports expected. Then remove the report-only header or keep at low sampling. Do not leave the endpoint unauthenticated without a limiter.
- Verify with e2e: no inline script/style, no `eval`, TT violations count 0 in console across every screen (collect `securitypolicyviolation` events in Playwright).
- Evaluate removing `wasm-unsafe-eval` (item 18).

Load test against free-tier limits (local workerd/miniflare only, `scripts/load/*.mjs` using plain `fetch` and `WebSocket`, no new dependency):

- Scenarios: 30 users, 25k messages/day equivalent compressed (about 17 msg/min sustained, 10x burst), join/leave churn, 10 voice participants in one channel, 25 push devices per message, reconnect storm after a deploy (all clients at once), media upload of 25 MB chunks.
- Measure: Worker CPU per request (median, p99; limit 10 ms, goal 5 ms), DO row writes per message (goal <= 3), D1 rows read/written per scenario extrapolated to a day (limits in `~/Anas/Claude/references/cf-free-tier.md`: 100k requests/day, 85k DO writes, D1 5M reads/100k writes), WebSocket messages per second, memory.
- Output a table: scenario, requests/day, DO writes/day, D1 reads/writes/day, % of limit. Anything over 70 % becomes a fix or a documented ceiling in DEPLOY.md. Local numbers are relative only; real CPU is measured on first deploy (checklist).
- Also: backup/export drill (MASTER_PLAN): export a guild and an account, delete, confirm the files contain only ciphertext plus allowed metadata, import path or restore description documented.

## 8. Docs to write or update

Files: `README.md` (what it is, features, "not included" list, quick start, third-party licences), `docs/ARCHITECTURE.md` (components, DO/D1/R2 data flow, key hierarchy, message path, voice path, push path, diagrams as ASCII), `docs/SECURITY.md` (threat model, what the server can and cannot see, residual risks from MASTER_PLAN section 9, all DOC items above, how to report a vulnerability), `docs/BOT_API.md` (update for final behaviour), `docs/DEPLOY.md`, `docs/DATA_MAP.md` (missing today, required by security rule 10: every stored field is ciphertext, hash or allowed metadata, per table and DO). Update at the end: SECURITY_NOTES "Phase 10 review", BLOCKED.md, DECISIONS (Phase 10 entry), PROGRESS. `relay.md` is updated by the session that finishes the phase.

### DEPLOY.md must contain exactly these sections (commands are for Anas to run; no agent runs them)

Prerequisites: `npx wrangler login`; Cloudflare account on the free plan; Realtime app and TURN key created in the dashboard.

1. Backup first (optional if wiping): `npx wrangler d1 export relay-chat-db --remote --output relay-backup.sql`.
2. Wipe old data (first deploy only, after Anas confirms; destructive):
   - D1: `npx wrangler d1 execute relay-chat-db --remote --command "PRAGMA foreign_keys=OFF; SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%';"` to list tables, then drop each (`DROP TABLE <name>;`), including `d1_migrations`, so migrations 0001-0021 re-apply from zero. (Alternative: delete and recreate the database with `npx wrangler d1 delete relay-chat-db` then `npx wrangler d1 create relay-chat-db` and paste the new id into `wrangler.jsonc`.)
   - Durable Objects: old `ChatRoom`/`Lobby`/`Guild` data is removed by deploying with a deletion migration, or by renaming classes with a new `migrations` tag in `wrangler.jsonc`; DEPLOY.md spells out which and the order (wipe tag first, deploy, then normal tag).
   - R2: `npx wrangler r2 object delete <bucket>/<key>` per object, or delete and recreate the bucket (`npx wrangler r2 bucket delete <name>`; `npx wrangler r2 bucket create <name>`).
3. Migrations: `npm run db:migrate:remote` applies 0010-0021 (none applied remotely yet; 0001-0009 already are unless step 2 wiped them). Check with `npx wrangler d1 migrations list relay-chat-db --remote`.
4. Secrets (`npx wrangler secret put NAME`, one at a time, value on stdin):
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (generate with `node scripts/vapid-keys.mjs`; also set the subject/contact var if the code needs it).
   - `REALTIME_APP_ID`, `REALTIME_APP_SECRET` (Cloudflare Realtime SFU app).
   - `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` (optional TURN, shared egress pool).
   - `PEPPER` (32 random bytes base64: `openssl rand -base64 32`), after F1 lands. Changing it later invalidates every password hash and TOTP secret: back it up in a password manager.
   - Vars (not secret) in `wrangler.jsonc`: `RP_ID` and `ORIGIN` for the final domain.
5. Deploy: `npm run check` then `npm run deploy`.
6. Make the first owner: the command already in `relay.md` (`UPDATE users SET role='admin', super_admin=1 ...`).
7. Smoke test: open the site, register, create a server, send a message, check `npx wrangler tail` for errors and CPU time.
8. Rollback: `npx wrangler rollback` (code only; D1 and DO data do not roll back; restore D1 from the step 1 export with `npx wrangler d1 execute relay-chat-db --remote --file relay-backup.sql`).
9. Custom domain and cron: cron every 15 minutes is in `wrangler.jsonc`; confirm in the dashboard.

## 9. Manual test checklist for Anas (goes to `docs/MANUAL_TESTS.md`, tick boxes, note device and time)

Setup: two people or two devices, one on Wi-Fi, one on mobile data, secrets above set.

- SFU join: join a voice channel; both hear each other; leave and rejoin; 10th participant works, 11th refused; if "voice server" 502 appears, check `worker/realtime.ts` paths (BLOCKED.md).
- SFU push/pull: publish mic, camera, screenshare; viewers pull; unwatch stops the pull; mute/kick/timeout by a moderator actually stops audio (item 10).
- Egress meter: watch the admin usage page while streaming 5 minutes; compare to the Cloudflare dashboard figure; check the 80 % video cut and 25 GB/day stop by lowering the cap temporarily if possible.
- Cameras: front/back, switch device, deny permission, unplug mid-call. Screenshare: tab, window, whole screen, 1080p60 and 4K confirm, stop via browser bar, PiP, fullscreen.
- Two networks: A on Wi-Fi, B on 4G/5G, then swap; behind a strict NAT (TURN used); network drop and reconnect mid-call.
- Push on real devices: Android Chrome (installed PWA), Windows Chrome/Edge, Firefox; app closed, backgrounded, foreground (should not push); mention vs normal; mute and DND; tap deep-links; 410 clean-up by removing the device in browser settings; passcode set means no preview text; measure CPU with `npx wrangler tail` for a message with many devices (`PUSH_FANOUT_CAP`).
- Install/update: install the PWA; deploy a trivial change; toast appears; reload once; ignore 7 days (or set the clock) banner; `minBuild` blocking screen; kill switch `killSw:true`; uninstall and reinstall.
- Offline outbox: airplane mode, send messages, see them queued; reconnect, they send once, in order, no duplicates; read cached history offline; cold start offline lands on sign-in (expected).
- Security spot checks: wrong password lockout, 2FA, passkey add/remove with re-auth, passcode lock then open search and drafts (item 3), logout clears local data.
- Accessibility: NVDA (Windows) and TalkBack (Android) through sign-in, send, server settings, voice; Arabic RTL layout; light mode contrast on a real phone outdoors.
- Backup/export drill: export, delete account, confirm contents.

## 10. Step list (files, parallel vs sequential)

| Step  | Type                                                                                   | Mode                      | Files                                                                                                              |
| ----- | -------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| S0    | Confirm baseline: `npm run check`, size, test counts                                   | seq                       | none                                                                                                               |
| A1-A8 | Pen-test tests                                                                         | parallel R                | `worker/__tests__/pentest/*.test.ts` (new, no clash)                                                               |
| A9    | Fuzz tests                                                                             | parallel R                | `worker/__tests__/fuzz/*`, `src/lib/__tests__/fuzz/*` (new)                                                        |
| A10   | Supply-chain audit                                                                     | parallel R                | scratch only                                                                                                       |
| A11   | Secrets scan                                                                           | parallel R                | scratch only                                                                                                       |
| A12   | UI/a11y/i18n audit (items 23-27)                                                       | parallel R                | read `src/`, extend `e2e/a11y.ts` last                                                                             |
| F1    | Secrets/auth fixes                                                                     | seq                       | `worker/security.ts`, `authv2.ts`, `passkeys.ts`, `env.ts`, `wrangler.jsonc` vars, migration 0022 if schema needed |
| F2    | Guild DO fixes                                                                         | seq                       | `worker/guild.ts`, `guild-mod.ts`, `guild-automod.ts`, `guild-bots.ts`, `guild-push.ts`, cron in `worker/index.ts` |
| F3    | Identity fixes                                                                         | seq                       | `shared/profile.ts`, `worker/guild-settings.ts`, members mapper, webhook create                                    |
| F4    | Client privacy (passcode seal)                                                         | seq                       | `src/lib/guilds/searchIndex.ts`, drafts, `src/lib/offline/*`                                                       |
| F5    | SFU revoke (flagged)                                                                   | seq                       | `worker/guild-voice.ts`, `realtime.ts`                                                                             |
| F6    | UI: lazy dialogs, contrast, i18n, admin push rows, registry table, voice-defers-update | seq (one agent at a time) | `src/components/guilds/dialogs.tsx` split, `src/components/*`, `src/i18n/*`, `src/lib/swUpdate.ts`, admin usage    |
| F7    | Headers/CSP report-only, cache headers into shared                                     | seq                       | `shared/securityHeaders.ts`, `public/_headers`, `scripts/gen-headers.mjs`, `worker/index.ts`                       |
| L1    | Load test scripts and table                                                            | seq after F2              | `scripts/load/*`                                                                                                   |
| D1    | Docs (section 8)                                                                       | seq, can overlap with L1  | `README.md`, `docs/*.md`                                                                                           |
| G     | Final gate: `npm run check`, e2e, `npm run semgrep`, size budget, fresh audits re-run  | seq                       | none                                                                                                               |

Rule: if time runs out, cut in this order (last cut first): item 29, item 11, F5 (keep as DOC), A12 extras. Never cut F1, F2, F3, F4, secrets scan, supply-chain, DEPLOY.md, the manual checklist.

## 11. Final report outline

1. Summary: what shipped, test counts (worker, client, e2e), bundle sizes against 520/155 kB, migrations 0010-0021 (+0022 if any).
2. Items closed (table, numbers from section 1), items documented as limitations, items waiting for real services.
3. Pen-test results: findings by severity, fixed or accepted, each with test name.
4. Fuzz results: targets, crashes found.
5. Supply chain: advisories, licences, pinned status. Secrets scan: clean or list to rotate.
6. CSP/Trusted Types soak result; load-test table with % of free-tier limits and the first thing to buy (Workers Paid, $5/month) if over.
7. Docs written and where.
8. What Anas must do manually, in order: secrets, wipe (only after confirming), migrations, deploy, owner command, manual checklist.
9. Residual risks (copied from SECURITY.md, plainly stated).
