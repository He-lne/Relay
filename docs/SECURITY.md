# Security

## Reporting a problem

Tell the owner directly (the person who runs the deployment) and do not post details in a public place. Send what you
did, what you expected and what happened. There is no bounty. This is a small private service for friends.

## What it protects against

An attacker who is: a stranger on the internet; a signed-in member trying to exceed their permissions; a server member
trying to read a channel they cannot see; a moderator or admin trying to read messages; someone who steals a database
dump; someone with a stolen session cookie; a malicious webhook or bot owner. It does **not** protect against: the site
owner running modified code (they control the Worker and could ship a client that steals keys); a compromised device;
Cloudflare itself; traffic analysis (who talks to whom and when).

## What the server can and cannot see

| Thing                                                     | Server sees                                                        | Server cannot                                                     |
| --------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Server channel messages, reactions text of messages, pins | ciphertext, author, channel, time, size                            | read the text                                                     |
| Secret chats                                              | ciphertext (plaintext is refused)                                  | read the text                                                     |
| Normal 1:1 and group chats (older system)                 | plaintext                                                          | n/a: **not** end-to-end encrypted. Use a secret chat or a server. |
| Passwords                                                 | only HMAC(pepper, authKey)                                         | the password; offline guessing needs the `PEPPER` secret as well  |
| Identity and channel keys                                 | wrapped / sealed copies                                            | open them                                                         |
| Media                                                     | R2 ciphertext chunks                                               | decrypt them                                                      |
| Voice and video                                           | media passes through the Cloudflare SFU, encrypted in transit only | n/a: **no** end-to-end media encryption                           |
| Push                                                      | encrypted ids-only payloads go to the push service                 | the service learns a size class and the time                      |
| Webhooks and bots                                         | plaintext posts, by design (marked "not encrypted")                | they never read member messages                                   |

No endpoint, for any role, returns message content to admins. The owner account can review a normal 1:1 conversation
only through an audited endpoint (older system); server channels and secret chats are ciphertext for everyone.

## Defences in place

- Worker checks the session and membership **before** any Durable Object; non-members get 404, never 403.
- Same-origin check on every write and WebSocket upgrade; strict CSP (no inline script), Trusted Types, HSTS, COOP/CORP
  (`shared/securityHeaders.ts`, tested). API responses are sandboxed.
- Parameterized SQL only; `npm run semgrep` and a test fail on anything built from data. Schema validation rejects
  unknown fields and oversize bodies before parsing.
- Login: Argon2id in the browser, server HMAC with a Worker-secret pepper (the Worker refuses to run without it),
  per-IP and per-user limits, 2-step verification (TOTP secret sealed at rest, five attempts per challenge claimed
  atomically), passkeys (ES256, user verification required, password needed to add **or remove** one).
- Uploads: typed by magic bytes, dimension limits, `nosniff`, sandbox CSP, EXIF stripped on the client; server media is
  ciphertext with daily quotas that cannot be refunded by under-filling a reservation.
- Sockets: at most 10 per person per server, a burst cap closes a flooding socket, typing needs `send` in a real channel.
- Names: profile names, webhook names and bot names strip bidi and zero-width characters; webhook and bot names cannot
  equal "System" or a member's name (look-alike fold, capital I and lowercase l treated alike).
- Blocks hide pronouns, status and banner in the server member list as in profile cards.
- Supply chain: production dependencies are pinned exactly; `npm audit` clean for production; signatures checked.
- Secrets scan of git history found nothing real (three false positives, allow-listed in `.gitleaks.toml`).
- Logs record error names, never message text, ids or request bodies.
- Tested: `worker/__tests__/pentest/` (auth, permissions matrix, media, sockets, bots, injection), fuzzers in
  `worker/__tests__/fuzz.test.ts` and `src/lib/__tests__/fuzz/`, and a UI audit (`e2e/a12-audit.spec.ts`).

## Residual risks (accepted, with why)

1. **Voice is not end-to-end encrypted.** SFU forwarding needs the packets. (SFrame is a later option.)
2. **Already-subscribed SFU audio/video survives mute, kick, timeout or lost `speak`** until that client's peer
   connection closes; only new pulls are refused. Needs the real SFU's answer shape to fix (docs/MANUAL_TESTS.md).
3. **A modified client can lie about its bitrate**; the rate-report quorum and the 80 % video cut bound the harm. A
   viewer with `connect` can watch the biggest declared stream and spend the server's video budget (no per-viewer quota).
4. **A short app passcode (4 to 8 digits) can be brute-forced offline** by anyone who copies the browser profile. It
   deters casual access, not a forensic attacker. Without a passcode the search index and offline data sit on disk
   in the clear (and are wiped on logout).
5. **Seal poisoning on legacy channels:** a keyless member can upload a garbage seal on a channel created before key
   checks existed. A fresh deployment has no such channels; kick the member otherwise.
6. **In-memory limits reset when a Durable Object sleeps** (bulk delete, moderation limiter, automod rate, interaction
   throttle). Each is also bounded by D1 limits or small caps; a restart gives at most one extra burst.
7. **Display-name changes after a nickname is set** are not re-checked against nicknames in other servers (needs a
   fan-out to every server). The webhook badge and the creation-time checks are the mitigation.
8. **Push counters are approximate per isolate**, the dedupe window is 50 messages, and an endpoint is an unguessable
   capability (a second person signing in on the same browser takes it over).
9. **The owner account can review plaintext of normal 1:1 and group chats** (older system, audited, never secret chats).
10. **A moderator cannot lift the timeout of someone who left**; reports of a deleted channel disappear; `defangMentions`
    is cosmetic for webhook text (mentions never ping either way). All bounded (28 days).
11. **Media downloads are checked against server membership, not the channel** the file was posted in; the id is only
    inside ciphertext (defence in depth, low).
12. **`wasm-unsafe-eval` stays in the CSP** for the noise suppressor's WebAssembly; no script `eval`.
13. **Account lockout** per username (10 attempts/15 minutes) can be used to annoy a known name; the owner can still use a passkey.
14. **Cloudflare free plan limits** are the real availability ceiling (see the admin Overview); the app degrades
    (mentions-only push, video cut, upload stop) instead of failing.

## Operating it safely

Back up `PEPPER`. Never set `MODE`. Keep `relay-backup.sql` and `.dev.vars` out of the repo and out of zips (the
`.wrangler/` folder holds a local test database). Rotate `VAPID_*`, `REALTIME_APP_SECRET` and `TURN_KEY_API_TOKEN` in
the Cloudflare dashboard if you suspect a leak. Run `npm audit --omit=dev` before each deploy.
