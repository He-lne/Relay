# Relay architecture

Telegram/Discord-style chat that runs entirely on the Cloudflare free plan. One Worker serves the app and the API;
state lives in D1 (accounts, membership), Durable Objects (live rooms, servers) and R2 (encrypted media).

```
 Browser (React PWA)                                   Cloudflare
 ┌──────────────────────────┐   HTTPS / WSS   ┌─────────────────────────────────────────┐
 │ src/  UI, keys (WebCrypto)│ ──────────────▶ │ Worker  worker/index.ts                  │
 │ service worker (sw.js)    │                 │  auth, same-origin check, rate limits,    │
 │ IndexedDB / localStorage  │                 │  membership check BEFORE any DO call      │
 └──────────────────────────┘                 │      │            │             │         │
        ▲  Web Push (encrypted, ids only)      │      ▼            ▼             ▼         │
        │                                      │  D1 (SQLite)   ChatRoom DO   Guild DO     │
   push service ◀──────────────────────────────│  users,        1:1 + group   one per server│
   (Google/Mozilla/…)                          │  sessions,     chat, media   channels,    │
                                               │  rooms, guilds,              ciphertext,  │
   Cloudflare Realtime SFU ◀── tracks/new … ───│  usage         Lobby DO      media ledger, │
   (voice/video/screenshare)                   │                (presence)    voice seats  │
                                               │  R2 bucket relay-media: encrypted chunks  │
                                               └─────────────────────────────────────────┘
```

## Components

| Part               | Where                                                                       | What it does                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client             | `src/`                                                                      | React 19, Tailwind 4, Vite. Initial JS is budgeted (520 kB raw / 155.5 kB gzip, `scripts/size-budget.json`); servers, voice, admin, settings and dialogs load lazily. |
| Shared             | `shared/`                                                                   | Types, permission bits, password rules, profile/name cleaning, bot limits, push payload, security headers, crypto helpers used by both sides.                         |
| Router             | `worker/index.ts`                                                           | Security headers, same-origin check on writes and WebSocket upgrades, routes, cron.                                                                                   |
| Accounts           | `auth.ts`, `authv2.ts`, `security.ts`, `passkeys.ts`, `account.ts`          | Login v2, 2-step verification, passkeys, sessions and devices.                                                                                                        |
| 1:1 and group chat | `rooms.ts`, `room.ts` (ChatRoom DO), `lobby.ts`, `features.ts`, `secret.ts` | Older chat system (plaintext in normal chats, ciphertext-only in secret chats).                                                                                       |
| Servers            | `guild.ts` (Guild DO) and `guilds*.ts`, `guild-*.ts`                        | Channels, roles, overrides, ciphertext messages, reactions, pins, read state, media ledger, moderation, automod, webhooks and bots, push fan-out, voice seats.        |
| Voice              | `realtime.ts`, `guild-voice.ts`, `guilds-voice.ts`, `src/lib/voice/`        | HMAC-bound session tokens, same-channel pulls, per-stream egress meter.                                                                                               |
| Push               | `push.ts`, `webpush-crypto.ts`, `guild-push.ts`, `public/sw.js`             | RFC 8291 encrypted payloads (ids only), prefs mirrored from the client.                                                                                               |
| Usage              | `usage.ts`                                                                  | Daily counters against free-plan limits; admin Overview shows them.                                                                                                   |

## Key hierarchy (end-to-end encryption)

```
password ──Argon2id (browser)──▶ authKey (sent, server stores HMAC(pepper, authKey))
                              └▶ wrapKey ──wraps──▶ identity keys (X25519 + Ed25519, non-extractable in session)
identity X25519 ──ECDH+HKDF──▶ seals each channel's epoch key to each member
channel epoch key (AES-256-GCM, random, rotated when someone leaves or is removed)
        └▶ encrypts every message; the AAD binds guild, channel, epoch, author, kind, client id
recovery key ──wraps──▶ identity keys (shown once; the only way back after a forgotten password)
```

The server never receives the password, the identity private keys or any epoch key. It stores sealed copies it cannot
open. `shared/crypto/` holds the code; `docs/SECURITY.md` lists what the server can still see.

## Message path (server channel)

1. Client encrypts under the current epoch key (`shared/crypto/channelKeys.ts`) and `POST`s
   `/api/guilds/:id/channels/:cid/messages` with `{body, epoch, clientId}`.
2. Worker: session, same-origin, rate limit, `requireMember` (D1, cached) then forwards to the Guild DO. A non-member gets
   404, never 403.
3. Guild DO (writes are serialised): permission check (`shared/permissions.ts`), slow mode, dedupe by `clientId`,
   ciphertext-format check (plaintext is refused), insert, broadcast to sockets that have `view`, then push fan-out.
4. Clients decrypt locally. Search, drafts and the offline cache are local only (sealed when an app passcode is set).

Edits and deletes use the same path; the author edits, `manageMessages` deletes. Reactions, pins and read markers are
plain metadata in the DO.

## Voice path

Join returns an SFU session and an HMAC token bound to user, guild, channel, session and expiry. Publishing and pulling
go through the Worker proxy, which only allows pulling tracks of the same channel and meters egress per stream
(25 GB/day, video cut at 80 %). Voice is encrypted in transit only (no end-to-end media encryption). 1:1 calls are
peer-to-peer WebRTC with optional TURN.

## Push path

The client mirrors its notify settings per server (`PUT /api/guilds/:id/push-prefs`). When a message is stored the Guild
DO picks recipients (member with `view`, not the author, no live socket, prefs allow it), encrypts `{v,k,g,c,n}` per
device (RFC 8291) and posts to the device's push endpoint. The push service sees a size class only. The service worker
shows a generic notification and deep-links to the channel.

## Storage and limits

D1 holds identities and membership; Durable Objects hold the busy data close to the users; R2 holds only ciphertext
chunks. Cron every 15 minutes expires disappearing messages, prunes old rate-limit rows and expired invites, and once a
day removes push devices not seen for 45 days. Per-table and per-DO contents: `docs/DATA_MAP.md`.

## Build and release

`npm run check` = prettier, oxlint, `tsc -b`, vitest (worker and client), build (also stamps `sw.js` and
`version.json`), size gate. `npm run semgrep` fails on any SQL that is not a literal or `sql\`\``template. End-to-end
tests:`npm run e2e`(Playwright, four viewports). Deployment:`docs/DEPLOY.md`.
