# Phase 5 plan: voice channels (Cloudflare Realtime SFU)

## Honest limits (also in docs/BLOCKED.md)
- No Cloudflare login, no deploy: the SFU path is built against a mock `fetch` of the Realtime HTTP API and a fake `RTCPeerConnection`. It is NOT verified against the real SFU. First-deploy test list in the final report.
- Voice is NOT end-to-end encrypted in this phase (SFU terminates DTLS-SRTP hop by hop). SFrame via Insertable Streams is deferred (D1 option, needs per-browser testing). The UI says so ("Voice is encrypted in transit, not end-to-end").
- Global hotkeys, tray, desktop shell: not built (no desktop app in scope). Push-to-talk works while the tab is focused.

## Server
1. `worker/realtime.ts`: `createRealtime(env, fetchImpl = fetch)`: `newSession()`, `tracks(sessionId, body)` (push offer / pull), `renegotiate(sessionId, sdp)`, `closeTracks(sessionId, mids)`. Base `https://rtc.live.cloudflare.com/v1/apps/${REALTIME_APP_ID}`; bearer `REALTIME_APP_SECRET`. Both optional secrets (`wrangler secret put`); when missing `voiceConfigured(env)` is false and join returns 503 "Voice is not set up on this server". Timeouts 5 s, no retries, never log SDP.
2. Guild DO: table `voice(user_id PRIMARY KEY, channel_id, session_id, self_muted, self_deafened, srv_muted, srv_deafened, joined_at) WITHOUT ROWID`. Max 10 participants per voice channel (SFU fan-out is N×(N-1) streams). Methods `voiceJoin`, `voiceLeave`, `voiceSelf`, `voiceModerate` (srv mute/deafen/move; `muteOthers`/`deafenOthers`; move needs `muteOthers` and `connect` for the target), `voiceState`. No heartbeats: a user's guild socket closing removes their voice row (webSocketClose), plus the existing alarm sweeps rows older than 12 h. Broadcast `{type:"voice", channelId, userId, state|null}` through `broadcastTo` (view-filtered). Permissions: `connect` to join, `speak` else forced muted.
3. Worker routes under `/api/guilds/:id/voice/*`: `POST join {channelId}`, `POST leave`, `POST tracks` (proxy: session must belong to caller; body size capped 20 kB; only `/tracks/new` and `/renegotiate` shapes), `PATCH self`, `PATCH members/:uid`, `GET state`. Rate limits: join 20/15 min, self 60/min. Outsiders 404.
4. Metering: migration 0016 `usage_daily.voice_mb`. On leave, add estimated egress `(participants-1) × seconds × 0.0075 MB/s` (Opus 64 kbps). Hard stop for new joins at 25 GB/day (850 GB / 30 days, 1000 GB pool minus CyberBuns share); admin usage shows it.
5. Rows: join 1, leave 1 delete, self toggles 1 each (rate-limited). No per-audio-frame cost: media flows client↔SFU, never through the Worker or DO.

## Client (lazy chunk, main bundle untouched)
- `src/lib/voice/sfuClient.ts` (push mic track, pull others by session/track names, renegotiate, ICE restart on failure, reconnect with backoff), `audioGraph.ts` (input gain, noise gate, AnalyserNode speaking detection, per-user gain 0–200 %, `setSinkId`), `voiceStore.ts`, push-to-talk/push-to-mute (in-tab key).
- UI: voice channels in the tree show participants live; `VoiceBar` (mute, deafen, leave, devices, quality), participant context menu (per-user volume/mute; server mute/deafen/move for permitted roles), join/leave sounds, mic test with live meter.
- Settings (registry, en/ar/fr, wired): `voiceInputDevice`, `voiceOutputDevice`, `voiceInputVolume`, `voiceOutputVolume`, `voiceNoiseGate`, `voiceGateThreshold`, `voicePushToTalk`, `voicePushToTalkKey`, `voiceBitrate` (16–128 kbps), `voiceJoinSounds`. Reuse existing echo/AGC/noise-suppression entries if present.

## Tests
Mock-fetch tests for realtime.ts (auth header, timeouts, error mapping, no SDP in logs); DO tests (permissions per bit, cap 10, socket close removes, moderation, metering); fake-RTCPeerConnection tests for sfuClient; audioGraph pure helpers; e2e: join a voice channel with Chromium fake media against a mock realtime (env override `REALTIME_BASE` only when `MODE=test`) and see the participant list and mute state.
