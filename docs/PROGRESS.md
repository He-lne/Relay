# Relay progress (resume from here)

Run mode: autonomous, full permission, local commits only (no push/deploy/wipe/Cloudflare login).
Node: `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c <cmd>`
Named subagents are not registered: use general-purpose agents told to read .claude/agents/<name>.md.
Agents editing the same files must not run together; e2e needs E2E_PORT and --workers=1.

## Next step

Phase 5 (voice channels on Cloudflare Realtime SFU, docs/MASTER_PLAN.md section 4 Phase 5 and section 6): write docs/PHASE5_PLAN.md, cf-free-tier audit, build against a mock SFU (no Cloudflare login), log what cannot be verified in docs/BLOCKED.md. Run reviewers one at a time or on disjoint files (parallel reviewers collided on ChannelView.tsx in Phase 4). Phase 4 DONE.

## Log

- Phase 0 DONE: tests (worker 73, client ~80, e2e 44), tooling, splits, lazy chunks, no poll, DO room cache, settings engine + generated All-settings page, i18n en/ar/fr + RTL. Gates run: code-slop/perf, UI/a11y, security review; all findings fixed (commits a054c76, bf3cf2c, cd7cc93). Main JS 451 kB raw / 131.6 kB gzip.
- Known leftovers (logged, not blocking): ~60 light-mode text-zinc-400 icon/timestamp usages outside settings; English literals remain in ChatLayout/CallScreen/ChatInfo/admin (translate in later phases as touched); owner can read plaintext of non-secret chats until Phase 2 removes it.
- 2026-12-22: Phase 1 slices done; fixed string-pack race (registerStrings) and passkey form focus loss.
- 2026-12-22: Phase 2 DONE: Guild DO, R2 chunked encrypted media, export/delete, usage meter + hard budget stop, photo quality setting; reviews fixed (see DECISIONS).
- 2026-12-22: Phase 3 DONE: roles/permissions/overrides, categories, sealed+signed channel keys with rotation, invites/bans/rules, TOFU pins, servers UI (en/ar/fr), reviews fixed. Main JS 463.4 kB / 135.3 kB gzip.
- 2026-12-22: Phase 4 DONE: markdown, mentions (+metadata, row-cost metering), reply/edit/delete/react, pins (lazy), local search index, drafts, slow mode, 4 settings; reviews fixed. Main JS 464.6 kB / 135.6 kB gzip.
