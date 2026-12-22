# Relay progress (resume from here)

Run mode: autonomous, full permission, local commits only (no push/deploy/wipe/Cloudflare login).
Node: `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c <cmd>`
Named subagents are not registered: use general-purpose agents told to read .claude/agents/<name>.md.
Agents editing the same files must not run together; e2e needs E2E_PORT and --workers=1.

## Next step

Phases 0-10 are DONE (code, tests, docs). What is left is for Anas, by hand: docs/DEPLOY.md (backup, wipe, migrations 0001-0021, secrets incl. PEPPER, deploy, owner, smoke test, rollback) and docs/MANUAL_TESTS.md (real SFU, devices, networks). Open items are in docs/BLOCKED.md ("Phase 10"). Nothing was pushed, deployed or wiped.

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
- Phase 10 DONE (2026-12-22): audit tests merged (13 first-run failures triaged: 10 test bugs, 11 real findings fixed, 1 accepted; docs/PHASE10_FINDINGS.md). Fixes: PEPPER secret (fail closed), ORIGIN pin, sealed TOTP, atomic 2FA attempts, password to remove a passkey, socket and typing caps, upload quota ledger, webhook/bot names, blocked members, I/l fold, cleaner idempotency, push suppress @everyone/roles, invite sweep, drafts off disk with a passcode, cache headers in shared, contrast token, admin usage card, guild voice defers updates, pinned prod deps + audit fix, logs name errors only. Docs: README, ARCHITECTURE, SECURITY, DATA_MAP, DEPLOY, MANUAL_TESTS. e2e: a12-audit is opt-in (A12=1); without it the full e2e run is shorter (the last full run, with the four a12 projects, took 1.1 h).
