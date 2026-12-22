# Phase 10 audit findings (merged; fix list for F1-F7)

## A10 supply chain + A11 secrets (done, read-only)

- Git history (120 commits) and tracked tree: no real secret. 3 gitleaks hits are false positives (test VAPID pair in vitest.config.ts, RFC 8291 vector, a code line). No rotation needed unless the vitest VAPID pair was ever set in prod (it was generated separately).
- `npm audit --omit=dev`: 0 vulnerabilities. Full audit: 4 HIGH, one dev-only chain (ws -> miniflare -> wrangler / @cloudflare/vite-plugin). Fix: `npm audit fix`, or bump wrangler and @cloudflare/vite-plugin; then `npm run check`.
- Pin prod deps exactly: `npm i -E @sapphi-red/web-noise-suppressor@0.4.1 qrcode-generator@1.4.4 react@19.3.1 react-dom@19.3.1`; `npm prune`.
- Signatures: 147 verified. Install scripts only in dev tooling (esbuild, workerd, fsevents). Licences: prod 6 packages all MIT; dev has LGPL (sharp-libvips) and MPL-2.0 (lightningcss), not distributed.
- LOW: no CI/.github (optional workflow: `npm ci --ignore-scripts && npm run check && npm audit --omit=dev && npm audit signatures` + gitleaks pinned by SHA). Un-ignore `.dev.vars.example` (`!.dev.vars.example`). Add `.gitleaksignore`. README "Third party" section.
- INFO: wrangler.jsonc has the real D1 database_id (identifier, not a credential); workers.dev subdomain in README/relay.md/push.ts; author email in commit metadata. Do not zip the folder with .wrangler/ (local test DB).
- LOW: worker source map in dist/relay_chat (git-ignored, not served); worklet sourceMappingURL comment points at a missing map. Optional: build.sourcemap false for worker; strip comment.
- LOW: worker/index.ts:84, room.ts:643, room.ts:886, index.ts:284 log whole Error objects; log name only.
- Not run: trufflehog (optional), knip/depcheck.

## A1-A9, A12 audit results (tests merged; status after the fixes)

Tests added: `worker/__tests__/pentest/a1-auth, a2-permissions, a4-media, a5-websocket, a6-bots, a7-injection`,
`src/lib/__tests__/fuzz/` (parsers), `e2e/a12-audit.spec.ts` (collects, never fails). The audit agents wrote tests
that had never been run; 13 failed on first run. Triage: 10 were bugs in the tests (wrong request shape, rate limit
429 from the Guild's own limiter, idempotent deletes answering 200, a regex scanner that misread multi-line SQL, an
overwritten private-channel override), fixed in the tests; the rest were real findings.

| #   | Finding                                                                                                  | Severity | Status                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1   | 2-step attempt counter read-then-write: 12 parallel guesses evaluated more than 5                        | medium   | **Fixed** (`UPDATE ... WHERE attempts < 5 RETURNING` before the check; `security.ts`)                                       |
| 2   | Completing a tiny upload refunded the daily quota (reserve/complete loop)                                | medium   | **Fixed** (`uploads.reserved` column keeps the reserved size for the quota)                                                 |
| 3   | A message flood on one socket was never capped                                                           | medium   | **Fixed** (300 frames / 10 s closes the socket with 1008)                                                                   |
| 4   | Unlimited sockets per user per server                                                                    | medium   | **Fixed** (10, then 429)                                                                                                    |
| 5   | Typing for a nonexistent channel id was relayed to all members                                           | low      | **Fixed** (channel must exist)                                                                                              |
| 6   | A timed-out member's typing indicator was broadcast                                                      | low      | **Fixed** (typing requires `send`)                                                                                          |
| 7   | Webhook/bot names kept bidi and zero-width characters; could mimic a member                              | medium   | **Fixed** (`cleanName` uses `cleanLine`; creation refuses "System" and member look-alikes)                                  |
| 8   | `POST /read` accepted any message id, including another channel's                                        | low      | **Fixed** (clamped to the channel's newest id)                                                                              |
| 9   | Gallery `?tab=constructor` reached SQL as a non-fragment (500)                                           | low      | **Fixed** (`Object.hasOwn`)                                                                                                 |
| 10  | `cleanLine/cleanStatus/cleanMultiline` not idempotent (NFC before stripping)                             | low      | **Fixed** (strip, NFC, strip)                                                                                               |
| 11  | `parseOptionValues` read inherited keys (option named `constructor`)                                     | low      | **Fixed** (`Object.hasOwn`)                                                                                                 |
| 12  | Media download checked against server membership, not channel                                            | low      | **Accepted** (id only inside ciphertext; test kept as skipped "ACCEPTED (low, DOC)")                                        |
| 13  | A12 UI audit (desktop light only completed): 412 touch targets under 24 px, 40+ muted texts at 2.5-2.6:1 | medium   | Contrast **fixed** for bare `text-zinc-400` (guard test); small targets and untranslated ar/fr strings listed in BLOCKED.md |

## Plan items F1-F7: outcome

- F1 done: `PEPPER` Worker secret (fails closed outside `MODE=test|dev`), `ORIGIN` pin for passkeys, TOTP secrets
  sealed with a pepper-derived key (legacy plaintext still read), atomic attempts, password required to remove a passkey
  (passkey cap already existed).
- F2 done: invite sweep in cron; `@everyone`/role suppress honoured server-side; socket and typing hardening; upload quota.
  Item 14 (push 403) was already handled. Items 4 (legacy epoch) and 5 (hibernation-reset limiters) are **documented**
  in SECURITY.md (a fresh deployment has no legacy channels; each limiter is also bounded elsewhere).
- F3 done: webhook/bot names (6), I/l fold (7), blocked members payload (9). Item 8 (display-name change vs nickname in
  other servers) documented (needs a fan-out to every server).
- F4 done: drafts never touch disk while a passcode is set; the search index was already sealed.
- F5 documented (SFU revoke needs the real answer shape; MANUAL_TESTS).
- F6 partly done: contrast token, admin usage card with push rows, guild voice defers updates, registry entries verified
  (`confirmModActions`, `commandPickerEnabled` wired; `jumpToFirstUnread` is gone). Not done: lazy-splitting
  `dialogs.tsx`, English literals in older components, touch-target pass, registry table (see BLOCKED.md).
- F7 done: cache rules moved into `shared/securityHeaders.ts` with a test. CSP report-only soak needs a deployed site.
- A10/A11 fixes: log error names only, `.dev.vars.example`, `.gitleaksignore`, pinned production dependencies, dev
  audit fixed, optional CI workflow (see the next commit).
