# Relay bot and webhook API (Phase 8h/8i)

Both are plaintext by design: the server never sees member messages, so a webhook or bot can neither read them nor post encrypted ones. Their posts are marked "not encrypted" in every client. There are no outbound requests from Relay (no callbacks, no outgoing webhooks).

## Turning it on

1. A member with Manage webhooks creates a webhook or bot (server members list, Webhooks / Bots buttons). The secret is shown once; only a hash is stored.
2. A member with Manage channels turns on "Allow unencrypted bot posts" for each channel that should accept them (off by default).
3. The site owner can switch all of it off (Admin, Site controls, "Webhooks and bots").

## Tokens

- Webhook link: `POST /api/hooks/:guildId/:hookId/:secret.:tag`
- Bot token: `Authorization: Bot <guildId>.<botId>.<secret>.<tag>` (shown whole when created).
- `tag` is an HMAC checked by the Worker before anything else runs, so guessed links cost nothing. Wrong or revoked tokens answer 401 with the same body. Rotate to replace the secret (the old one stops working at once).
- Send no browser `Origin` header. Requests carrying one are refused with 403.

## Webhook

`POST` JSON `{ "content": "text", "username"?: "name" }`, up to 2000 characters. Answers 201. Mentions (`@everyone`, `@here`, user mentions) are defanged: they show as text and never notify. Needs the channel flag (409 otherwise).

## Bot REST (all need the bot token)

| Endpoint                                   | Scope      | Body                                                                                                                                                              |
| ------------------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /api/bots/commands`                   | `commands` | `{commands: [{name, description, options}]}` replaces the list (max 25; names `a-z0-9_-`, options typed `string`/`int`/`bool`, max 5)                             |
| `POST /api/bots/interactions/:id/response` | `commands` | `{content, ephemeral?}` ephemeral reaches only the person who ran the command; public becomes one plaintext message (needs the `post` scope and the channel flag) |
| `POST /api/bots/messages`                  | `post`     | `{channelId, content}`                                                                                                                                            |

## Gateway

`GET /api/bots/gateway` with the bot header and a WebSocket upgrade (no `Origin`). One socket per bot; a newer one replaces the older. Send nothing: any frame you send closes the socket (1008). Keep-alives: send the text `ping`, the edge answers `pong` without waking anything. The bot receives only:

```json
{
  "type": "interaction",
  "id": "...",
  "command": "roll",
  "options": { "sides": 20 },
  "channelId": "...",
  "userId": "...",
  "username": "..."
}
```

Never messages, members' keys or channel content. If the bot is offline when someone runs a command, the person sees "That bot is offline" and nothing is stored. Interactions expire after 60 seconds; answer once.

## Limits (free-tier protection)

30 posts per minute and 500 per day per webhook or bot; 1000 per day per server; 3000 per day for the whole site. Slash commands: 5 per 10 seconds per person, 500 per day per server. Over a limit: 429 with `code` `rate_minute` or `rate_day` and `Retry-After` (seconds). Kill switch on: 503.

## Users

Type `/` in the composer to pick a command (needs Use commands and Send messages; the setting "Command picker" in Settings, Chat only hides the list). Running a command sends its name and options to the bot unencrypted; the picker says so.
