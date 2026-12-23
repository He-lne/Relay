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

## Phase 6 server (video/screenshare): trust model and unverified Realtime behaviour

- No per-track bitrate or ingress cap API is known for the Realtime SFU; media goes browser to SFU. The meter therefore trusts the declared `maxKbps` x 1.2 (named constant `VIDEO_OVERHEAD`). A modified client can declare 300 and send 20000. Mitigations built: only members with `video`/`stream` can publish (4K needs `stream` + the confirm flag), viewers' honest clients send a `rate-report` when inbound is above 1.5x declared (the pull is re-rated; two distinct reporters close the stream and strip that publisher's video for the UTC day), lowering a descriptor never lowers a running pull, and admission control plus the 60 s tick stop video at 80 % of the day cap. Residual risk: a hostile publisher whose viewers are also hostile or absent. NOT built: daily reconciliation against Cloudflare's own usage figure (needs an API token and a documented endpoint; check whether one exists).
- Unverified (written from memory): that `PUT tracks/close` with `force: true` closes PULLED tracks without a client SDP exchange (`realtime.forceClose`), and that the `tracks/new` answer lists each pulled track as `{mid, trackName, sessionId?, errorCode?}` (the Guild reads `mid`/`errorCode` from it; if the shape differs, pulls stay "unbound": still metered, but a viewer `close` by mid cannot match them and they only end on leave/expiry). No call exists to close a whole SFU session; leave/grace/expiry close each recorded mid instead.
- A disabled camera still sends a few kbps and is metered at full `maxKbps` (safe overcount). TURN relay traffic is not metered.

## Phase 6 client (video/screenshare): unverified

- Built against fake RTCPeerConnection/MediaStream only. Not run with a real camera, `getDisplayMedia`, `setCodecPreferences` on a real SFU answer (the SFU may not accept AV1/VP9: the offer keeps all codecs, only reordered), PiP, fullscreen, or two browsers. Closing a published track sends `close` with a client offer (`sessionDescription`) and accepts an answer or an offer back: the real Realtime shape is unverified.
- Not built: pre-join camera preview lives in a "Test camera" button shown in the channel list when the server has a voice channel; brightness/contrast are session-only (not in the registry); no simulcast, background blur or quality choice for viewers.

## Deferred (not blocked): Phase 7 extras

Local/custom fonts by name, scheduled themes, per-channel wallpapers, custom server emoji and stickers, slash-command palette, saved replies, translate-on-demand, spellcheck dictionary editor, keyboard shortcut editor, banner images and animated avatars, activity line, birthday, email digest. See DECISIONS "Phase 7 scope".

## Phase 8 backend: not done in the 8a-8e slice

- `manageWebhooks`, `manageInvites`, `useCommands` bits exist but gate nothing yet (8g-8i). No endpoint sets `auditRetentionDays` (8j). `PATCH /roles/everyone` has never been routable (role id must be a uuid).
- Seal poisoning is detectable and recoverable, not preventable: the key check is public. A malicious keyholder or rotator can still disrupt; the fix is to kick them.
- Already-subscribed voice tracks of a timed-out member are not force-closed (same limit as Phase 5); new pulls and joins are blocked.

## Phase 8f/8g: not done

- Automod text rules cannot be enforced by the server (it cannot read messages). Bare domains ("example.com" with no http or www) are not detected as links. Moderators' own matching messages are collapsed for readers (the reader's client does not know the author's permissions).
- Not built: warn action, "new member" rules, alert/log channels per event, keyword list import, raid mode beyond pausing invites and slow-mode presets, per-invite use log, invite expiry cleanup (expired rows stay until revoke-all).
- `jumpToFirstUnread`, `confirmModActions` and `commandPickerEnabled` registry entries still open (8j).
- No screen-reader pass was possible; the e2e audit checks names, targets, contrast and overflow in the new dialogs.

## Phase 8h/8i: not done

- Outbound webhooks and HTTP callbacks (excluded by R9: subrequest limit, SSRF, retry storage).
- Bot features beyond slash commands: reading messages (impossible, E2E), attachments, embeds, buttons, modals, option autocomplete.
- Webhook/bot "last used" time, avatar upload, per-command permissions.
- Production measurement of gateway wall time on the free tier.

## Phase 9 backend: needs real services

- CPU per push measured only locally (0.16 ms, workerd test runtime). Re-measure on the first deploy with `wrangler tail` CPU time for a message with 25 devices; if over about 0.4 ms each, lower `PUSH_FANOUT_CAP` in `shared/push.ts` and default more servers to mentions-only.
- No real push service is contacted by tests (fetch is mocked). Real delivery, 410 clean-up and `Retry-After` behaviour need V2 on real devices after VAPID secrets are set (`node scripts/vapid-keys.mjs`, `wrangler secret put`). Migration 0021 must be applied remotely (`npm run db:migrate:remote`) before deploying this code.
- Admin usage page does not show the new `pushSent/pushDropped/pushDead` fields yet (they are in `readUsage().today/days`); UI is a client task.

## Phase 10: not done or needs real services

- **Needs a deployed site or real devices** (docs/MANUAL_TESTS.md): SFU request paths and answer shapes (`worker/realtime.ts`), egress numbers, TURN, cameras and `getDisplayMedia`, two-network matrix, real push delivery and 410 handling, push CPU at 25 devices, gateway wall time, install/update on devices, screen readers, CSP report-only soak.
- **F5 SFU revoke** (force-close already subscribed tracks on mute/kick/timeout): not coded; needs the real pull answer shape. Documented in SECURITY.md residual risk 2.
- **F6 not done:** splitting `src/components/guilds/dialogs.tsx` into lazy dialogs (the Servers chunk stays at its current size, initial JS is within budget); English literals in ChatLayout, CallScreen, ChatInfo and the admin screens (the A12 audit lists the untranslated strings in `ar` and `fr`); touch targets under 24 px (A12 listed 412 buttons, mostly small icon buttons in dialogs; the Saved Messages button and bare `text-zinc-400` were fixed); the per-key registry behaviour table; gradient banner contrast.
- **A12 audit coverage:** the collector (`A12=1 npm run e2e -- e2e/a12-audit.spec.ts`, about 10 minutes per project) only produced complete data for desktop light; the guild screen timed out and later projects hit the 10 minute limit. It is now opt-in so the normal e2e run no longer takes an hour.
- **Load test (L1)** `scripts/load/*`: not written. Run a few friends through a real session and watch `wrangler tail` and the admin Overview instead.
- **F2 items documented instead of fixed:** legacy epoch seal poisoning (no legacy channels after the first-deploy wipe), limiters that reset on Durable Object sleep, display-name change vs nickname across servers (needs a fan-out to every server).
- **Not run:** trufflehog, knip/depcheck, a CSP report-only soak.
- Supply chain: dev-tool licences LGPL (sharp-libvips) and MPL-2.0 (lightningcss) are not distributed.

## 2026-12-23: known e2e flake (pre-existing)

`e2e/offline.spec.ts:59` ("read saved ciphertext, queue a send...") fails when run alone and with 2 workers, and passed once in a single-worker full run. It fails the same way on the commit before this session (69822fc): the "msgs" store in IndexedDB is still empty 10 s after the first online send. Not investigated further. Full e2e this session: desktop-light + phone-dark, 91 passed, 1 failed (this one), 10 skipped; the desktop-dark project was not run.
