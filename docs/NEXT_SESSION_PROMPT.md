# Next session prompt (paste everything below the line)

---

Project: Relay (~/Anas/Projects/Relay). Read only relay.md first, then docs/GAPS.md and docs/BLOCKED.md.
The site is live at https://relay-chat.bunbunchat.workers.dev and works. This session is a quality pass on two things:
(1) UI polish and customization, (2) the logic underneath. Treat both as "find what is wrong, prove it, fix it".

PERMISSIONS: full permission for local work, commits, `git push origin main` and `npm run deploy` (Worker only).
HARD LIMITS: never delete or wipe deployed data (D1, R2, DOs), never touch ~/nixos-config or my downloads folder, never spend
money, never print or commit secrets. Applying a new D1 migration to production is allowed only if it is additive, after
`wrangler d1 export` to ~/Anas/Projects/Relay-backup. Node: `nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c <cmd>`.
At most 3 agents at once; they must not edit the same files. Never ask me questions: decide, log it in docs/DECISIONS.md.

## Part A. Logic audit first (do not skim)

Before changing anything, write docs/LOGIC_AUDIT.md. Read the code paths, do not guess. For each area list concrete defects
with file:line, a failing test that proves it, and the fix. Areas, in this order:

1. Message pipeline in servers: send, outbox/retry, ordering, duplicates, edit, delete, reactions, pins, read state, unread
   and mention badges, history paging, socket reconnect and gap fill. Look for races, lost messages, double sends, stale state.
2. Rich messages (src/lib/guilds/rich.ts and src/components/guilds/rich): polls are reactions (vote races, single-answer
   change of mind is two requests, no server-side close), view-once is local only, disappearing needs the server clock, key
   rotation vs pictures sealed under an older epoch, attachment cache and memory (blob URLs never revoked), upload failure
   cleanup, per-day media quota feedback to the user.
3. Key handling: joining late, rotation on leave, "waiting for keys" states, a member who never gets a key. Every dead end
   needs a visible, actionable message.
4. State management: src/lib/guilds/guildStore.ts and settingsStore are large. Find duplicated sources of truth, effects that
   re-run, subscriptions that leak, un-memoised selectors causing whole-list re-renders. Measure with a 2,000 message
   channel (React profiler or a timing test), then fix the worst three.
5. Settings: registry vs UI drift, values that save but do nothing, values that apply but do not save, sync across devices,
   defaults, migration of old values. Write one test that walks the whole registry and proves each entry is read somewhere.
6. Errors: every `catch {}` that swallows, every promise without a catch, every place the user sees a raw server string.
7. Offline/PWA: outbox, queued states, service worker update, cache versioning.
8. Voice and video: only code review plus tests (I cannot test real devices). List what is unverified.

Fix everything found, smallest correct change, test first. Delete dead code. No new feature work in Part A.

## Part B. UI polish (design review loop)

Use the skills in ./.claude/skills (impeccable, ui-ux-pro-max, frontend-design, design-review, web-design-guidelines).

1. Screenshot every screen at 390x844 and 1440x900, light and dark, English and Arabic: sign in, chat list, 1:1 chat,
   group info, server shell, channel, member list, voice bar, call screen, every settings tab, admin, every dialog.
   Review them as a critical designer. Write the list of flaws in docs/UI_REVIEW.md (spacing rhythm, type scale, alignment,
   hierarchy, empty states, loading skeletons, hover/focus/pressed states, icon consistency, density, motion, RTL mirroring).
2. Build a small design system first: spacing, radius, elevation, type scale and motion tokens in src/index.css, then shared
   primitives (Button, IconButton, Field, Select, Switch, Tabs, Sheet, Menu, Badge, Avatar, EmptyState, Skeleton). Replace
   one-off Tailwind strings with them screen by screen. Keep initial JS under budget (scripts/size-budget.json, keep new UI lazy).
3. Make it feel like a product: skeleton loading instead of spinners, optimistic UI, smooth transitions that respect
   reduced motion, keyboard shortcuts with a cheat sheet (?), a command palette, drag and drop upload, paste an image to send,
   emoji picker with search and recents, message hover toolbar, jump-to-unread, scroll anchoring that never jumps.
4. Server polish: channel list drag reorder, server icon and banner, role colour and icon, per-server profile (nickname,
   avatar, banner, bio), welcome screen, server rules gate, member list grouped by role with presence.
5. Fix touch targets under 24 px, contrast failures and English literals left in ar/fr (docs/BLOCKED.md F6).

## Part C. Customization (maximum, but simple to use)

Principle: few visible controls, deep options behind "More". Everything live-previews and has a reset.

- Themes: pick one colour from a palette and derive the whole theme (surface, bubbles, accents, borders) with guaranteed
  contrast (shared/theme/contrast.ts); import/export a theme as a short code; scheduled light/dark.
- Profile: live banners, avatar frames and effects, profile themes, badges, bio with formatting, connections, per-server profiles.
- Chat: bubble shapes, density, font family and size, line spacing, timestamp format, message grouping window, per-chat
  wallpaper (not only global), per-chat accent, custom notification sound per chat, pinned and folder tabs for chats.
- Servers: custom emoji and sticker upload per server (sealed like pictures), server theme colour, channel icons.
- Every new option must be in the settings registry, in OPTIONS_CATALOG.md, in en/ar/fr, and covered by a test.

## Part D. Finish

Run, in order, and fix until green: prettier, `npm run check`, `npm run semgrep`, full e2e on a fresh port
(`E2E_PORT=<port> npm run e2e -- --workers=1`, new specs need a unique CF-Connecting-IP). Update docs (README, GAPS,
DECISIONS, ARCHITECTURE if structure changed, MANUAL_TESTS for anything needing a real device), trim relay.md (<60 lines),
commit in small logical commits, `git push origin main`, `npm run deploy`, smoke test the live URL.

End with ONE plain report: what was wrong (with numbers: bugs found and fixed, tests added, bundle size, render timings
before and after), what changed in the UI, what I must test by hand.
