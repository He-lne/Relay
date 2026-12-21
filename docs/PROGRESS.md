# Relay progress (resume from here)

Run mode: autonomous, full permission, local commits only (no push/deploy/wipe/Cloudflare login).
Node: `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c <cmd>`

## Next step

Phase 0 steps 2+3 (tests) and 4+5 (split, lazy) in parallel; then 6,7,9,10,11,12.

## Log

- 2026-12-21: baseline docs committed.
- Phase 0 step 1 done (npm run check, e2e work; see docs/BASELINE.md).
- Phase 0 step 2 done (42 worker tests, 0022b5a). Step 3-5 agent running; then 6 (needs client split done), 7 (worker, running), 9, 10, 11, 12.
- Phase 0 step 7 done (131537d, room cache; 58 worker tests). Waiting on client agent (steps 3-5).
- Phase 0 steps 3,4,5 done (client tests 21, e2e 8, splits, lazy; main 449kB/131kB gz). Next: 6, 9 (engine then UI), 10, 11, 12 with agents.
- Phase 0 steps 6,11 done (6629c5f). Running: step 9 engine core, step 10 i18n. Then: settings UI, full gate (run e2e with agents idle, --workers=1).

## i18n scaffold (Phase 0 step 10)

Done: src/i18n (en/ar/fr, useT, plurals, Intl helpers, picker, tests), logical Tailwind classes in src/components (all components), dir=auto on message text.
Translated: AuthScreen, PasswordStrength, Sidebar + sidebar/_, Composer(+Parts), Dialogs, SettingsDialog shell, RoomAvatar names, relative time.
Still English (translate in later phases): ChatLayout, ChatPane/ChatInfo/ChatExtras/GroupSettings/Members/MessageBubble/MessageMenu/PollDialog/SearchPanel/SecretPanels/SharedContent/VoicePlayer, all settings tabs, admin/_, CallScreen/CallPill, LockScreen, QuickSwitcher, DeviceHelp, InviteDialog, ImageViewer, ui.tsx labels, shared/password.ts messages, server error messages.

- Phase 0 step 9 engine core done (4d9ce9e), step 10 i18n done. Next: settings UI (generic page from registry, 3 langs), then Phase 0 gates.
