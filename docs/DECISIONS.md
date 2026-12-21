# Relay decisions (answered by Anas, 2026-12-21)

- D1 Encryption: **everything end-to-end** (DMs, group DMs, all server channels). Search is local; previews come from the sender's client; push text generic by default.
- D2 Voice: **Cloudflare Realtime SFU**; 1:1 stays P2P.
- D3 Login: **Argon2id in the browser + passkeys + TOTP**.
- D4 Old data: **delete everything and start fresh** (no import, no archive). Executed at the first deploy of the new version, after showing exactly what will be deleted (D1 tables, Durable Objects, media) and asking Anas to confirm at that moment. Nothing is deleted before that.
- D5 Scale: **10-30 friends, 1-3 servers** on the free plan.
- Delivery: the web version is the test bed; the goal is a real cross-platform app friends can just be sent (PWA link, desktop installer, Android APK; iOS via PWA unless Anas pays for an Apple account). See MASTER_PLAN section 11.
- Budget: **free plan only for now**. No paid features; usage page and warnings; if limits fill, degrade (lower limits, 1080p cap, slower) instead of charging.
- Domain: **stay on workers.dev**. Passkeys and installed apps are tied to that hostname, so the Worker name must be chosen once and never renamed. Plan keeps passkeys optional (password + TOTP always work) so a future move to a custom domain does not lock anyone out.
- Languages: **English, Arabic (right-to-left), French**. i18n and RTL are built into the first UI work (logical CSS properties, `dir` handling, translated strings file per language, locale-aware dates/numbers, bidi-safe message text, Arabic-capable fonts). Every new string goes through the strings system in all three languages.
- Devices: **Android phones and Windows PCs** (plus Mariam/friends' browsers). Priority builds: PWA, Android APK (with phone screenshare), Windows installer. macOS, Linux and iPhone native apps are dropped from the plan unless Anas asks later (iPhone stays PWA-only; no Apple account, no ReplayKit).

## Autonomous-run decisions (agent, 2026-12-21)

- Phase 0 step 8 (rate limits): dropped, as the plan itself proposes (near-zero saving, would loosen per-user limits).
