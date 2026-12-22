# Phase 7 plan: customization

Existing (do not rebuild): the settings engine (`shared/settings`, sealed blob sync, generated All-settings page), light/dark themes, accent, density, font, uiScale, bubble options, wallpaper, avatar shape, time format, sounds, notification toggles, privacy toggles, avatar upload, presence. Phase 7 adds what is missing and wires it to real behaviour. A registry entry without behaviour is not shipped.

## Scope decision (logged in DECISIONS)

Shipped: 7a appearance and accessibility; 7b profile and per-server identity; 7c notification levels; 7d region and device options. Deferred to docs/BLOCKED.md (not built): custom/local fonts by name, scheduled themes (sunrise/sunset), per-channel wallpapers, custom server emoji/stickers, sticker/GIF, slash-command palette, saved replies, translate-on-demand, spellcheck dictionary editor, keyboard shortcut editor, banner images and animated avatars (R2 asset cost, needs its own audit), activity line, birthday, email digest.

## 7a Appearance and accessibility (client only, zero server cost)

Theme builder: accent, secondary accent, background, surface, text, muted text, link, danger, mention highlight, corner radius 0-24, saved presets (max 10), import/export JSON validated by schema (colour hex only, no CSS strings, no URLs), contrast checker that warns below WCAG AA and refuses to save text/background below 3:1. Applied by setting CSS custom properties on the root from validated values only. Additional: `fontSizeChat` (12-24), `lineHeight`, `letterSpacing`, `highContrast`, `reduceMotion` (system/on/off), `largerTargets`, `focusRingStyle`, `colorBlindPalette` (off/deuteranopia/protanopia/tritanopia as alternative semantic colours), `dyslexiaSpacing`, `emojiSize`, `sidebarWidth`, `serverRailSize`, `dateSeparators`, `usernameColorSource` (role/own), `messageLayout` cozy|compact|bubbles (guild channels, extends messageGrouping), `codeFont`.

## 7b Profile (D1 + Guild DO, small server cost)

Public profile fields on users: `pronouns` (<=24), `bio` (<=300, plain text + the markdown subset rendered client side), `statusText` (<=60), `statusEmoji` (1 grapheme), `statusExpiresAt`, `bannerColor` (hex), `profileAccent` (hex). Migration 0017 adds nullable columns. Writes: `PATCH /api/me/profile` (schema, rate limit 20/h). Reads join into the existing members payload (one extra column group, no extra query). Cleared on expiry lazily at read. Per-server nickname: `members.nickname` in the Guild DO (<=32, needs `changeNickname` = reuse `send` perm? new bit not available: reuse `invite`-free approach: any member may set own nickname; `manageRoles` holders may set others'), shown in member list, messages, mentions. Profile card UI: popover with banner colour, avatar, names, pronouns, status, bio, roles, joined date, shared servers not shown.

## 7c Notification levels (client + sealed blob, zero server cost)

Levels per scope (global > server > channel): all | mentions | nothing; suppress @everyone; suppress role mentions; mute until (15 min, 1 h, 8 h, 24 h, forever); quiet hours (start/end, weekdays, time zone aware, also silences sound); unread badge style (count|dot|none); sound volume. Stored in the settings blob under `notify.*` per-guild map (cap 50 guilds, 200 channel overrides). Guild notifications currently do not exist: wire guildStore message events -> notify() using the level resolver (pure function, unit-tested), respecting DND presence, focus state, `notificationPreview`. Mentions use ChannelInfo/mentions metadata. UI: server menu "Notification settings", channel context entry, global page entries.

## 7d Region and device

`timeZone` (auto|IANA), `firstDayOfWeek`, `numberFormat` (auto|latn|arab), `dateFormat`; per-device: `clearCaches` action (search index, drafts, caches), storage inspector (sizes of localStorage/IndexedDB/Cache), "Copy diagnostics" (app version, browser, feature support flags, egress level; NO content, keys, tokens, usernames), `experimentalFlags` (list from a registry, default empty), `lowPowerMode`.

## Free-tier cost

Only 7b touches the server: profile PATCH (1 D1 write), nickname (1 DO row write, rare). Profile fields ride existing member fetches. Everything else is client-side or inside the existing sealed settings blob (<=16 KB per guild map; enforce size cap and reject over-limit with a visible message).

## Security

Theme import is the main parser risk: strict schema, hex colours only, length caps, no CSS injection (values set via `style.setProperty` on known variable names only). Profile fields rendered as text. Diagnostics export excludes identifiers. Blob size cap enforced on write.

## Tests

Pure: contrast math, theme schema validation (fuzz hostile JSON), notification resolver truth table (scope precedence, mute expiry, quiet hours across midnight and time zones), diagnostics redaction. Worker: profile PATCH schema/limits/rate limit, nickname permissions, status expiry. Component: theme builder, profile card, notification dialog. e2e: change theme and see CSS variable, set status and see it in member list, mute channel suppresses notification.
