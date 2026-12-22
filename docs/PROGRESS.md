# Relay progress (resume from here)

Run mode: autonomous, full permission, local commits only (no push/deploy/wipe/Cloudflare login).
Node: `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c <cmd>`
Named subagents are not registered: use general-purpose agents told to read .claude/agents/<name>.md.
Agents editing the same files must not run together; e2e needs E2E_PORT and --workers=1.

## Next step

Phase 2 (Data layer, docs/MASTER_PLAN.md section 4): write docs/PHASE2_PLAN.md, run cf-free-tier-auditor on it, then build. Phase 1 is DONE (gates passed, findings fixed or logged in DECISIONS.md).

## Log

- Phase 0 DONE: tests (worker 73, client ~80, e2e 44), tooling, splits, lazy chunks, no poll, DO room cache, settings engine + generated All-settings page, i18n en/ar/fr + RTL. Gates run: code-slop/perf, UI/a11y, security review; all findings fixed (commits a054c76, bf3cf2c, cd7cc93). Main JS 451 kB raw / 131.6 kB gzip.
- Known leftovers (logged, not blocking): ~60 light-mode text-zinc-400 icon/timestamp usages outside settings; English literals remain in ChatLayout/CallScreen/ChatInfo/admin (translate in later phases as touched); owner can read plaintext of non-secret chats until Phase 2 removes it.
- 2026-12-22: Phase 1 slices done; fixed string-pack race (registerStrings) and passkey form focus loss.
