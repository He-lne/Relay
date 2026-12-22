# Relay progress (resume from here)

Run mode: autonomous, full permission, local commits only (no push/deploy/wipe/Cloudflare login).
Node: `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c <cmd>`
Named subagents are not registered: use general-purpose agents told to read .claude/agents/<name>.md.
Agents editing the same files must not run together; e2e needs E2E_PORT and --workers=1.

## Next step

Phase 6 (video and screenshare, docs/MASTER_PLAN.md Phase 6 and section 6 egress table): write docs/PHASE6_PLAN.md, cf-free-tier audit (video egress is the big cost: 1080p60 share 3.6 GB per viewer-hour; enforce caps), build against the mock SFU like Phase 5, gates ONE AT A TIME (parallel editors collide). Phase 5 DONE (voice backend worker/guild-voice.ts + realtime.ts, client src/lib/voice, UI VoiceBar/VoiceParticipants). Unverified against the real SFU: see docs/BLOCKED.md.

## Log

- Phase 0 DONE: tests (worker 73, client ~80, e2e 44), tooling, splits, lazy chunks, no poll, DO room cache, settings engine + generated All-settings page, i18n en/ar/fr + RTL. Gates run: code-slop/perf, UI/a11y, security review; all findings fixed (commits a054c76, bf3cf2c, cd7cc93). Main JS 451 kB raw / 131.6 kB gzip.
- Known leftovers (logged, not blocking): ~60 light-mode text-zinc-400 icon/timestamp usages outside settings; English literals remain in ChatLayout/CallScreen/ChatInfo/admin (translate in later phases as touched); owner can read plaintext of non-secret chats until Phase 2 removes it.
- 2026-12-22: Phase 1 slices done; fixed string-pack race (registerStrings) and passkey form focus loss.
- 2026-12-22: Phase 2 DONE: Guild DO, R2 chunked encrypted media, export/delete, usage meter + hard budget stop, photo quality setting; reviews fixed (see DECISIONS).
- 2026-12-22: Phase 3 DONE: roles/permissions/overrides, categories, sealed+signed channel keys with rotation, invites/bans/rules, TOFU pins, servers UI (en/ar/fr), reviews fixed. Main JS 463.4 kB / 135.3 kB gzip.
- 2026-12-22: Phase 4 DONE: markdown, mentions (+metadata, row-cost metering), reply/edit/delete/react, pins (lazy), local search index, drafts, slow mode, 4 settings; reviews fixed. Main JS 464.6 kB / 135.6 kB gzip.
- 2026-12-22: Phase 5 DONE: voice seats, Realtime proxy with same-channel pull checks and HMAC token, egress metering and caps, client SFU/audio/PTT, voice settings en/ar/fr; reviews fixed. Main JS 464.7 kB.
