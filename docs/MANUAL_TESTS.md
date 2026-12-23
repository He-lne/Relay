# Manual test checklist (things only real services and devices can prove)

Tick each box and note the device and the time. Setup: the app deployed (docs/DEPLOY.md), secrets set, two people or
two devices, one on Wi-Fi and one on mobile data, `npx wrangler tail` open in a terminal.

## Voice (Cloudflare Realtime SFU)

- [ ] **SFU join:** two people join a voice channel and hear each other; leave and rejoin; the 11th person is refused. If joining answers 502, check the request paths in `worker/realtime.ts` (docs/BLOCKED.md).
- [ ] **SFU push/pull:** publish mic, camera and screenshare; viewers pull each; unwatching stops the pull.
- [ ] **Revoke (item 10 in docs/PHASE10_PLAN.md):** a moderator mutes, kicks, times out or removes `speak` from someone who is already listening: does the audio stop? (Known gap: it may not until they reconnect. Write down what you saw.)
- [ ] **Egress meter:** stream video for 5 minutes with the admin Overview open; compare "Voice egress" with the Cloudflare dashboard figure; the 80 % video cut and the 25 GB/day stop only trip when the cap is lowered (edit `DAILY_BUDGET.voiceKb` locally, do not do this in production).

## Cameras and screenshare

- [ ] Camera front and back, switch device, deny the permission, unplug mid-call.
- [ ] Screenshare: tab, window, whole screen; 1080p60 and 4K; stop from the browser bar; picture-in-picture; fullscreen.
- [ ] Phone browsers cannot share their screen (Android Chrome, Firefox Android); check the app says so instead of failing silently.

## Networks

- [ ] A on Wi-Fi, B on 4G/5G, then swap.
- [ ] A behind a strict NAT or corporate network (TURN used for 1:1 calls).
- [ ] Drop and restore the network in the middle of a call; both sides recover.

## Push on real devices

- [ ] Android Chrome (installed app), Windows Chrome or Edge, Firefox: enable notifications in Settings.
- [ ] App closed, backgrounded, and in the foreground (the foreground must not push).
- [ ] A mention versus a normal message; mute, Do Not Disturb, "suppress @everyone"; tapping opens the right channel.
- [ ] Remove the device in the browser settings: the next push cleans it up (410) and the device list updates.
- [ ] With an app passcode set, the notification shows no message text (it never has any).
- [ ] CPU per message with many devices: `npx wrangler tail` shows CPU time for a post in a server with about 25 devices.

## Install and update

- [ ] Install the app; deploy a trivial change; the "new version" toast appears; reload once.
- [ ] Ignore the toast for 7 days (or set the clock forward): the banner appears. `minBuild` in `version.json` shows the blocking screen.
- [ ] Join a voice channel, then deploy: the update waits until you leave.
- [ ] Uninstall and reinstall.

## Offline and outbox

- [ ] Airplane mode: send messages, they queue; reconnect, they send once, in order, no duplicates.
- [ ] Read cached history offline. A cold start offline lands on the sign-in page (expected).

## Security spot checks

- [ ] Wrong password lockout; 2-step verification with a recovery code; passkey add and remove (both ask for the password).
- [ ] Set an app passcode, lock, unlock: search, drafts and the offline cache only open after the PIN; draft text is gone from storage (Dev tools, Application, Local storage: no `relay:guild-drafts:v1`).
- [ ] Log out: local data (drafts, search index, offline cache, keys) is cleared.

## Accessibility

- [ ] NVDA (Windows) and TalkBack (Android): sign-in, send a message, server settings, joining voice.
- [ ] Arabic (right-to-left) layout in the main screens; French strings fit.
- [ ] Light mode on a phone outdoors: muted text is still readable.

## Export and delete drill

- [ ] Export your data; delete the account; confirm the export contents and that your messages show as removed.

## Profile look (2026-12-23)

- Settings > Profile: tap a quick look, open "More options", pick frame, shape, font, gradient name colour, card colour, add a link. The preview must change before saving. Save, reload, the same look is selected.
- Copy a look code on one device, paste it in the other account: banner, accent and look apply; links do not.
- On a real phone in Arabic: the gradient name and the frame look right, `@username` reads left to right.
- Open someone else's profile card and the server member list: their name style and avatar frame show.
