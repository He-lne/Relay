## Deferred (not blocked): Phase 4 extras

Stickers, GIF picker, polls in servers, link embeds, scheduled messages, reminders, disappearing and view-once messages, custom server emoji, syntax highlighting. Reason: each needs new infrastructure (R2 assets, a privacy proxy, cron) and its own free-tier audit. See DECISIONS "Phase 4 scope".

## Phase 5 (voice): cannot be verified locally

- The Cloudflare Realtime SFU is only exercised against a mock (`REALTIME_APP_ID`/`REALTIME_APP_SECRET` are not set and I do not log in to Cloudflare). Real join/push/pull, ICE behaviour, and egress numbers need a first-deploy test.
- End-to-end encrypted voice (Insertable Streams / SFrame) is deferred; voice is encrypted in transit only, and the UI states it.
- Global hotkeys, tray and the desktop shell are not built; push-to-talk works while the tab is focused.
- Realtime HTTP methods (server, written from memory, unverified): `POST sessions/new`, `POST sessions/{id}/tracks/new`, `PUT sessions/{id}/renegotiate`, `PUT sessions/{id}/tracks/close`. If the first deploy shows 502 "voice server" errors, check these methods and paths in `worker/realtime.ts` first. Also verify `REALTIME_APP_ID`/`REALTIME_APP_SECRET` (`wrangler secret put`) and that the response JSON shapes pass through.

## Phase 6 (video/screenshare): cannot be verified locally, partly deferred
- Same SFU/browser limits as Phase 5 (mock only). Real camera, `getDisplayMedia`, hardware encoders and two-network matrix need manual testing.
- Deferred (not done): background blur/replace (WASM model dependency), simulcast/SVC layers and viewer-side quality choice, stream preview thumbnails, separate pop-out window (PiP and fullscreen are built instead).
