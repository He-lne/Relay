# What Discord and Telegram have that Relay does not (yet)

Status: **Build** = you asked for it. **Maybe** = cheap, worth doing. **Hard** = needs a service, money, or a native app. **Skip** = decided against.

## Messages

| Feature                                             | Telegram | Discord | Status                                  |
| --------------------------------------------------- | -------- | ------- | --------------------------------------- |
| Stickers (packs, search, recent)                    | yes      | yes     | Build                                   |
| GIF picker                                          | yes      | yes     | Build (needs a GIF source, see below)   |
| Polls in servers (1:1 and groups already have them) | yes      | yes     | Build                                   |
| View-once and disappearing messages in servers      | yes      | no      | Build                                   |
| Link previews                                       | yes      | yes     | Skip (you said useless; also leaks IPs) |
| Custom server emoji                                 | no       | yes     | Maybe                                   |
| Scheduled messages and reminders in servers         | yes      | no      | Maybe                                   |
| Message translate                                   | yes      | no      | Hard (needs a translation service)      |
| Saved replies / quick replies                       | yes      | no      | Maybe                                   |
| Code syntax highlighting                            | no       | yes     | Maybe                                   |
| Forum channels, threads                             | topics   | yes     | Maybe (threads), Hard (forums)          |
| Message effects, reactions with paid emoji          | yes      | no      | Skip                                    |
| Stories, channels broadcast with views              | yes      | no      | Hard                                    |

## Calls and voice

| Feature                                     | Status                          |
| ------------------------------------------- | ------------------------------- |
| Per-viewer stream quality choice, simulcast | Hard (SFU behaviour unverified) |
| Background blur / replace                   | Maybe (WASM model, size budget) |
| End-to-end encrypted voice (SFrame)         | Hard                            |
| Soundboard, voice effects                   | Skip                            |
| Stage channels, voice-channel text chat     | Maybe                           |
| Group calls with more than 10 people        | Hard (free-plan egress)         |
| Live streams with unlimited viewers         | Hard                            |

**Calls, honestly:** voice, video, screenshare, camera switch, mute, noise suppression, echo cancellation and per-stream bitrate limits are built. Nobody has tested them with a real camera, a real SFU, or two networks. Not every quality option exists: there is no viewer-side quality picker and no simulcast. Test with a friend (docs/MANUAL_TESTS.md).

## Servers and community

| Feature                                                             | Status                                 |
| ------------------------------------------------------------------- | -------------------------------------- |
| Outbound webhooks, bots that read messages, buttons, modals, embeds | Hard (server cannot read E2E messages) |
| Server discovery, vanity URLs, boosts, community onboarding screens | Maybe (onboarding), Skip (boosts)      |
| Events / scheduled server events                                    | Maybe                                  |
| Server templates                                                    | Maybe                                  |
| Role icons, server banner, per-server profiles beyond nickname      | Maybe (profile look, links, name styles are done; per-server avatar/banner/bio are not) |
| Wallpapers per server, custom fonts, scheduled themes               | Maybe                                  |

## Apps and platform

| Feature                                  | Status                                               |
| ---------------------------------------- | ---------------------------------------------------- |
| Native Android app (APK), iOS app        | Hard (Phase 11; the web app installs as a PWA today) |
| Windows installer, global hotkeys, tray  | Hard (Phase 11)                                      |
| Bots API parity, public developer portal | Skip                                                 |
| Premium / payments                       | Skip (no money spent)                                |
| Phone number sign-up, contact sync       | Skip (privacy)                                       |
| Folders / chat filters                   | check README, probably present                       |
| Shortcut editor, animated avatars        | Maybe (avatar frames and shapes are done; animation needs a new upload path) |
