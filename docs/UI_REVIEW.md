# UI review (2026-12-22/23)

Screenshots: `docs/ui-before/` (baseline, 36 files, desktop only for server screens) and `docs/ui-after/` (after this session, includes phone and Arabic). Collector: `UIR=1 UIR_OUT=dir npm run e2e -- e2e/ui-review.spec.ts`.
**Coverage is partial:** desktop light/dark en+ar and phone light/dark ar are complete; phone en timed out in the settings loop (spec bug), and admin, call screen, voice bar and most dialogs were not captured.

## Flaws found (seen in screenshots)
1. Server shell used a second blue (sky) next to the app accent: send button, selected poll option, mention picker, focus rings. **Fixed** (accent everywhere in src/components/guilds).
2. Arabic: `fr_x@` instead of `@fr_x` in the chat header and sidebar footer (username not isolated). **Fixed** (`dir="ltr"` / bidi isolates on 20 sites).
3. Arabic: English literals in the empty chat ("Say hi"), draft label, "Connecting…/Reconnecting…", load error. **Fixed** (9 keys, en/ar/fr).
4. Server channel view: flat, no member list open by default on desktop, plain role-less author names (look styles now apply to names, avatars in the member list). Rail unread pill only for the open server (data limit: other servers' unread is not fetched).
5. Desktop chat: sent bubbles stop at 450 px with a big dead area right of the column; composer attach button floats away from the input on wide screens. Open.
6. Light theme: server rail (`bg-zinc-100`) and sidebar differ in tone from the DM sidebar; no shared surface token. Open (kit tokens added, not adopted).
7. Touch targets under 24 px remain in dialogs (BLOCKED.md F6). Open.
8. Profile editor: preview sits above the controls and scrolls away on phones. Open (make it sticky).
9. Gradient name does not mirror in RTL (90deg gradient). Open.
