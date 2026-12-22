# Data map: what is stored where, and in what form

Rule 10: every stored field is ciphertext, a hash, or allowed metadata. "Plain" below is metadata the server needs to
do its job. Message text of servers and secret chats is never plain. Normal 1:1 and group chats from the older chat
system keep plaintext messages (they are not end-to-end encrypted; use a secret chat or a server for that).

## D1 (SQLite, `migrations/`)

| Table                                                                                                                                        | Holds                                                                                                                                                         | Form                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                                                                                                                                      | username, display name, bio, pronouns, status, banner/accent, settings blob, role, `totp_secret`, `totp_pending`, recovery codes, `totp_last_step`, auth hash | Auth hash = HMAC(pepper, authKey). TOTP secrets are AES-GCM sealed (`v1.…`) with a key derived from `PEPPER`. Recovery codes are SHA-256 hashes. The rest is plain profile data. |
| `user_keys`                                                                                                                                  | identity public keys, password-wrapped private keys, recovery-wrapped copy                                                                                    | Public keys plain; private keys only as wrapped ciphertext.                                                                                                                      |
| `sessions`                                                                                                                                   | session token                                                                                                                                                 | Hash of the token; device and city labels plain.                                                                                                                                 |
| `login_challenges`, `webauthn_challenges`, `rate_limits`                                                                                     | short-lived sign-in state and counters                                                                                                                        | Hashed token; counters plain; swept by cron.                                                                                                                                     |
| `passkey_credentials`                                                                                                                        | credential id, public key, counter, name                                                                                                                      | Public material only.                                                                                                                                                            |
| `app_secrets`                                                                                                                                | local-dev pepper (only when `MODE` is `dev` or `test`)                                                                                                        | Unused in production (the `PEPPER` secret is).                                                                                                                                   |
| `rooms`, `room_members`, `messages`, `message_reactions`, `starred`, `poll_votes`, `media_views`, `link_previews`, `room_avatars`, `avatars` | 1:1 and group chats                                                                                                                                           | Normal chats: plaintext. Secret chats (`secret_keys`): ciphertext only.                                                                                                          |
| `blocks`, `group_bans`, `reports`, `admin_audit`, `site_settings`, `user_settings`                                                           | safety and admin                                                                                                                                              | Plain. A report holds a copy of the reported text as it was (secret chats: only if the reporter shares it).                                                                      |
| `push_subscriptions`                                                                                                                         | endpoint, p256dh, auth, label, last seen, fail count                                                                                                          | Endpoint and keys are the device's capability; not shown to other users.                                                                                                         |
| `guilds`, `guild_members`, `guild_invites`, `guild_bans`                                                                                     | server list, membership truth, invites, bans                                                                                                                  | Plain. Invite codes are the secret.                                                                                                                                              |
| `usage_daily`                                                                                                                                | message, R2, upload, voice, push counters per UTC day                                                                                                         | Counters only.                                                                                                                                                                   |

## Guild Durable Object (one per server; SQLite inside)

`channels`, `categories`, `roles`, `member_roles`, `members` (nickname, timeout), `overrides`: plain structure.
`messages`: **ciphertext** body plus author index, channel, epoch, times; `mentions`, `pins`, `reactions`,
`read_state`: ids and counters. `channel_keys`, `key_checks`: sealed epoch keys (opaque to the server).
`uploads`, `media`, `media_chunks`: ledger for R2 objects (sizes, counts, who). `webhooks`, `bots`, `commands`:
names, scopes, token **hashes**. `audit`, `reports`: moderation log (reasons are plain text typed by moderators).
`push_prefs`: each member's mirrored notification prefs. `voice*`: seats, mute state, descriptors, egress counters
(in memory and storage). `meta`: guild id and counters.

## ChatRoom Durable Object (one per 1:1 or group chat)

Live sockets, a membership/rules cache, and that chat's photos, voice notes and files. Secret-chat media is
ciphertext; media in normal chats is stored as sent.

## Lobby Durable Object (one global)

Online presence and sidebar events. In memory; nothing durable of value.

## R2 bucket `relay-media`

Encrypted media chunks keyed `guildId/uploadId/n`. The upload id only appears inside message ciphertext. The server
cannot decrypt them.

## In the browser

| Where                     | What                                                                                                                                        | Notes                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| IndexedDB (offline cache) | recent ciphertext rows per channel, outbox (ciphertext), share items                                                                        | With an app passcode rows are AES-GCM sealed with a PIN-derived key, bound to their row key. Ids, times and sizes stay clear. |
| IndexedDB (search index)  | decrypted message text for local search                                                                                                     | Sealed with the passcode key when set; wiped on logout. Without a passcode it is plaintext on disk (documented).              |
| localStorage              | `relay:settings:*`, `relay:appearance:v4`, `relay:voice:users:v1`, `relay.verifiedKeys`, banner and seal-salt keys, `relay:guild-drafts:v1` | Drafts are kept in memory only while a passcode is set. Private keys are never stored unwrapped.                              |
| Memory                    | session identity keys (non-extractable), channel keys                                                                                       | Gone on reload or lock.                                                                                                       |
| Push service              | encrypted `{v,k,g,c,n}` blobs                                                                                                               | No text, names or channel names.                                                                                              |

## Deleted on account deletion or removal

Sessions, keys, passkeys, push devices, memberships and rows owned by the user are deleted; messages stay but are
anonymized (server messages: author becomes a deleted-member marker). Servers the user owns are handed to the
longest-standing member or deleted when empty.
