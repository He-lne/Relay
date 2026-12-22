# Logic audit (2026-12-22)

Three read-only audits (client pipeline, settings/errors/offline, worker). 70 findings by reading code; none was run
against production. Status column: **Fixed** (with a test), **Open** (kept for a later session).

## A. Server-chat pipeline (client)

| #      | Where                              | Defect                                                                             | Status |
| ------ | ---------------------------------- | ---------------------------------------------------------------------------------- | ------ |
| A1     | guildStore.ts:351, ChannelView:942 | "Waiting for keys" banner is static: no retry, no event                            | Open   |
| A2     | keyring.ts:77                      | seal from a member who left is skipped forever                                     | Open   |
| A3     | keyring.ts:81                      | KeyChangedError swallowed in `load`, no channel banner                             | Open   |
| A4     | keyring.ts:101                     | rejected seal can never be replaced by same uploader                               | Open   |
| A5     | guildStore.ts:299                  | messages between first load and socket open are lost (no resync on first open)     | Open   |
| A6     | guildStore.ts:361                  | delete/edit/reaction during a history fetch is overwritten                         | Open   |
| A7     | guildStore.ts:841                  | direct send has no 409 stale-epoch recovery                                        | Open   |
| A8     | guildStore.ts:639                  | out-of-order append when decrypts finish out of order                              | Open   |
| A9     | rich/RichMessage.tsx:17            | picture that failed once is stuck                                                  | Open   |
| A10    | socket.ts:113                      | old socket's close sets `online=false` on the new guild                            | Open   |
| A11-12 | outbox.ts                          | joined flush loses retry; no retry on 429/5xx; sends overtake queue                | Open   |
| A13-14 | ChannelView:493,556                | stale loadOlder marks wrong channel exhausted; prevHeight consumed by wrong render | Open   |
| A15-16 | RichMessage:58                     | poll vote is two toggles, failure swallowed; closing frozen at mount               | Open   |
| A17    | guildStore.ts:1028                 | cross-guild stale structure write                                                  | Open   |
| A18    | guildStore.ts:1074                 | failed key rotation after ban is silent                                            | Open   |
| A19    | ChannelView:806                    | every keystroke re-renders every row; 2 selectors per row                          | Open   |
| A20    | attachments.ts:88                  | blob-URL cache never revoked or cleared on logout                                  | Open   |
| A21    | AttachSheet.tsx:106                | upload orphaned when send fails                                                    | Open   |

## B. Settings, errors, offline

Registry 108 keys: 5 never read (sessionLifetimeDays, idleSignOutMinutes, loginAlerts, keyChangeWarning,
requireReauthSensitive); ~31 core keys have two sources (registry vs `me.settings`); 106 keys missing from
OPTIONS_CATALOG.md; ~187 swallowing catches (about 14 hide a user-visible failure); ~35 sites show raw English server text.
B1 settings cache not scoped to account (leaks on logout/login) · B2 dual source of truth · B3 `refresh()` only on
All Settings page · B4 flush failures never retried · B5 mergeDocs resurrects reset keys · B6 five dead security settings ·
B7 behaviour test only greps words (comments pass) · B8 logout has no try/finally · B9-B10 passcode / leave-server cache wipe
failures swallowed · B11 sw.js clears outbox on any 401 · B12 poison item blocks outbox · B13 outbox flushes only active guild ·
B14 outbox drops items >7 days silently · B15-17 raw/English errors, hard-coded transport strings · B18 socket event
errors dropped · B19 failures show as empty state · B21-25 share target, SW navigation, reload loop guard, DB constants duplicated.
All Open except where marked in DECISIONS.md.

## C. Worker

| #      | Where                                        | Defect                                                                                         | Status    |
| ------ | -------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------- |
| C1     | guild.ts:189                                 | message ids reused after deleting the newest (no AUTOINCREMENT): `after=` misses, unread wrong | Open      |
| C2     | guild.ts:1534                                | reaction "**proto**"/"constructor" throws 500; emoji never validated                           | **Fixed** |
| C3     | guilds-members.ts:165                        | /members binds 101 params for a full guild (D1 limit 100)                                      | **Fixed** |
| C4     | room.ts:677                                  | no clientId dedupe in 1:1/group send                                                           | Open      |
| C5     | room.ts:960+                                 | react/edit/pin/vote skip accepted/blocked/adminsOnly checks                                    | Open      |
| C6     | room.ts:250                                  | per-socket rate bucket (N sockets = N buckets)                                                 | Open      |
| C7     | features.ts:154                              | group join races past the member cap                                                           | Open      |
| C8-9   | guild.ts:1010,995                            | permission re-check after await; idempotency only over last 50 messages                        | Open      |
| C10-11 | guild.ts:460, rooms.ts:60                    | uncapped unread COUNT per room/channel (D1 read cost)                                          | Open      |
| C12    | rooms.ts:67                                  | mention LIKE without escape/boundary, disagrees with live path                                 | Open      |
| C13-14 | lobby.ts                                     | no frame rate cap; last_seen write on every disconnect                                         | Open      |
| C15-17 | features.ts:719, rooms.ts:200, guilds.ts:258 | media orphan on expire failure; bad cursors silently ignored                                   | Open      |
| C18-20 | guilds.ts, guilds-members.ts, features.ts    | two-phase writes with no compensation; no admin hierarchy                                      | Open      |
| C21-23 | usage.ts, auth.ts, features.ts               | meter fails open; login-user counts successes (lock-out); preview redirect not revalidated     | Open      |

Verified fine: Guild DO methods are synchronous SQLite (no RMW races), guild join/invite caps atomic, poll votes atomic, alarms re-arm.
