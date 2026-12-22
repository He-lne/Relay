# Relay progress (resume from here)

Run mode: autonomous, full permission, local commits only (no push/deploy/wipe/Cloudflare login).
Node: `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c <cmd>`
Named subagents are not registered: use general-purpose agents told to read .claude/agents/<name>.md.
Agents editing the same files must not run together; e2e needs E2E_PORT and --workers=1.

## Next step

Phase 10 IN PROGRESS (final hardening). Audits A1-A12 (docs/PHASE10_PLAN.md) were run as read-only agents that only add new test files: pen-test in worker/__tests__/pentest/, fuzz in worker/__tests__/fuzz and src/lib/__tests__/fuzz, UI audit e2e/a12-audit.spec.ts; real bugs are `it.skip("FINDING: ...")` tests. Merged findings so far in docs/PHASE10_FINDINGS.md (A10/A11 done). Next: collect remaining audit reports (grep FINDING in tests, run the new tests), merge into PHASE10_FINDINGS.md, commit the new tests, then fixes F1-F7 ONE editor at a time (un-skip each FINDING test as it is fixed), then docs (README, ARCHITECTURE, SECURITY, DATA_MAP, DEPLOY, MANUAL_TESTS), then the final plain report. Phase 9 DONE.

## Log

- Phase 0 DONE: tests (worker 73, client ~80, e2e 44), tooling, splits, lazy chunks, no poll, DO room cache, settings engine + generated All-settings page, i18n en/ar/fr + RTL. Gates run: code-slop/perf, UI/a11y, security review; all findings fixed (commits a054c76, bf3cf2c, cd7cc93). Main JS 451 kB raw / 131.6 kB gzip.
- Known leftovers (logged, not blocking): ~60 light-mode text-zinc-400 icon/timestamp usages outside settings; English literals remain in ChatLayout/CallScreen/ChatInfo/admin (translate in later phases as touched); owner can read plaintext of non-secret chats until Phase 2 removes it.
- 2026-12-22: Phase 1 slices done; fixed string-pack race (registerStrings) and passkey form focus loss.
- 2026-12-22: Phase 2 DONE: Guild DO, R2 chunked encrypted media, export/delete, usage meter + hard budget stop, photo quality setting; reviews fixed (see DECISIONS).
- 2026-12-22: Phase 3 DONE: roles/permissions/overrides, categories, sealed+signed channel keys with rotation, invites/bans/rules, TOFU pins, servers UI (en/ar/fr), reviews fixed. Main JS 463.4 kB / 135.3 kB gzip.
- 2026-12-22: Phase 4 DONE: markdown, mentions (+metadata, row-cost metering), reply/edit/delete/react, pins (lazy), local search index, drafts, slow mode, 4 settings; reviews fixed. Main JS 464.6 kB / 135.6 kB gzip.
- 2026-12-22: Phase 5 DONE: voice seats, Realtime proxy with same-channel pull checks and HMAC token, egress metering and caps, client SFU/audio/PTT, voice settings en/ar/fr; reviews fixed. Main JS 464.7 kB.
- 2026-12-22: Phase 6 DONE: camera, screenshare (<=4K with confirm), watch-to-pull model, per-stream egress meter, degradation (video cut at 80 %), viewer rate-report quorum, grid/focus/PiP; reviews fixed. Unverified against real SFU/cameras. Main JS 464.9 kB.
- 2026-12-22: Phase 7 DONE: profiles/nicknames, theme builder, a11y/region/device options, notification levels; 3 gates fixed (nickname race, bio mention spoof, focus trap, notify memo, first-paint theme guard). Initial JS 514.8/153.2 kB.
- 2026-12-22: Phase 8 DONE: moderation, audit, automod, invites, webhooks, bots; 3 parallel read-only reviews + 2 fixers. Initial JS 515.0/153.3 kB. Migrations 0010-0020 not applied remotely.
- 2026-12-22: Phase 9 (web/PWA) DONE: push (RFC 8291), SW shell cache, update/install UX, offline ciphertext cache, outbox, share target, About; 3 reviews + 2 fixers. Initial JS 519.5/155.5 kB.
