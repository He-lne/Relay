# Deploying Relay (first deploy, wipe, upgrade, rollback)

Everything below is for **you to run by hand**. No agent runs any of it: it logs in to Cloudflare, deletes data and
deploys to production. Run the commands from the project folder. On NixOS prefix each `npm`/`npx` command with
`nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nodejs_22 -c`.

Before you start: `npm ci && npm run check && npm run semgrep` must pass locally. The free plan is enough.

## 0. Log in and check

```sh
npx wrangler login
npx wrangler whoami
npx wrangler d1 list            # relay-chat-db must be listed
npx wrangler d1 migrations list relay-chat-db --remote   # expect 0001-0009 applied, 0010-0021 pending
```

## 1. Backup (do this even if you plan to wipe)

```sh
npx wrangler d1 export relay-chat-db --remote --output relay-backup.sql
```

Keep `relay-backup.sql` outside the repo (it holds user rows and password hashes). Media and messages from the old
app are not usable by the new one (end-to-end encryption), so the backup is only a safety net.

## 2. Wipe old data (first deploy of the new version only; destructive and not undoable)

Decision D4 (docs/DECISIONS.md): old data is deleted, nothing is imported. Confirm you really want this, then:

**D1 (recommended: delete and recreate the database)**

```sh
npx wrangler d1 delete relay-chat-db
npx wrangler d1 create relay-chat-db
```

`create` prints a new `database_id`. Paste it into `wrangler.jsonc` (`d1_databases[0].database_id`). The id is an
identifier, not a secret. Skip the wipe on a second deploy or an upgrade: you would delete everyone's account.

(Alternative that keeps the id: list the tables with
`npx wrangler d1 execute relay-chat-db --remote --command "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"`
and run `DROP TABLE <name>;` for each one, including `d1_migrations`, so that 0001-0021 apply again from zero.)

**Durable Objects:** nothing to do. Old `ChatRoom` and `Guild` objects are addressed by ids that only existed in the
old D1 (random UUIDs), so after the wipe nothing can reach them; they hold no billable data you will notice. The
single `Lobby` object keeps only presence in memory. (To destroy them anyway you would add a `deleted_classes`
migration in `wrangler.jsonc`; not needed and riskier than leaving them.)

**R2:** create the media bucket if it does not exist, or empty it if it has old test files:

```sh
npx wrangler r2 bucket create relay-media        # "already exists" is fine
npx wrangler r2 object delete relay-media/<key>   # per object, or delete and recreate the bucket:
# npx wrangler r2 bucket delete relay-media && npx wrangler r2 bucket create relay-media
```

## 3. Apply the migrations (0001-0021 on a fresh database, 0010-0021 on the old one, and any later file)

```sh
npm run db:migrate:remote
npx wrangler d1 migrations list relay-chat-db --remote    # expect "No migrations to apply"
```

New migration files are added as `migrations/00NN_name.sql` and are applied in number order by the same command.

## 4. Secrets and variables

One at a time; the value is read from the prompt and never written to disk or the repo.

| Name                                    | Required  | How to get it                                                                                                                                                                                          |
| --------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PEPPER`                                | yes       | `openssl rand -base64 32`. **Back it up in a password manager.** Changing it later invalidates every password hash and 2-step secret. Without it the Worker refuses to log anyone in (500, by design). |
| `VAPID_PUBLIC_KEY` `VAPID_PRIVATE_KEY`  | for push  | `node scripts/vapid-keys.mjs` prints both. Without them push is off, nothing else breaks.                                                                                                              |
| `REALTIME_APP_ID` `REALTIME_APP_SECRET` | for voice | Cloudflare dashboard, Realtime (Calls) app. Without them joining a voice channel answers 503.                                                                                                          |
| `TURN_KEY_ID` `TURN_KEY_API_TOKEN`      | optional  | Cloudflare dashboard, TURN key (for 1:1 calls behind strict networks).                                                                                                                                 |

```sh
npx wrangler secret put PEPPER
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put REALTIME_APP_ID
npx wrangler secret put REALTIME_APP_SECRET
npx wrangler secret put TURN_KEY_ID
npx wrangler secret put TURN_KEY_API_TOKEN
```

Optional plain variables (add under `"vars"` in `wrangler.jsonc`, not secret): `ORIGIN` (for example
`https://relay-chat.bunbunchat.workers.dev`) pins passkeys to that origin; `VAPID_SUBJECT` is the contact URL sent to
push services. Do **not** set `MODE`: `MODE=test` and `MODE=dev` are for tests and local runs only (they allow a
pepper stored in the database). Passkeys and installed apps are tied to the host name, so never rename the Worker.

## 5. Deploy

```sh
npm run check
npm run deploy      # builds, then wrangler deploy
```

Check the cron in the dashboard (Workers, relay-chat, Triggers): `*/15 * * * *`.

## 6. Make yourself the owner

Register in the app first, then (replace `X` with your username):

```sh
npx wrangler d1 execute relay-chat-db --remote --command "UPDATE users SET role='admin', super_admin=1 WHERE username='X'"
```

## 7. Smoke test (10 minutes)

1. `npx wrangler tail` in one terminal; watch for errors and CPU time while you do the rest.
2. Open the site, register, sign out, sign in. Turn on 2-step verification and sign in again with a code.
3. Create a server, a text channel and an invite; open the invite in a private window with a second account.
4. Send a message from each side; both see it live. Upload a small photo.
5. Join a voice channel from both (see docs/MANUAL_TESTS.md for the full list).
6. Admin panel: Overview shows "Today's use of the free plan".
7. `curl -sI https://relay-chat.bunbunchat.workers.dev/ | grep -i -E 'content-security|strict-transport'` shows the headers.

## 8. Rollback

```sh
npx wrangler deployments list
npx wrangler rollback              # code only, to the previous deployment
```

Data does not roll back: D1, Durable Objects and R2 keep whatever the newer code wrote. To restore the database from
the step 1 export, delete and recreate it as in step 2 and then
`npx wrangler d1 execute relay-chat-db --remote --file relay-backup.sql` (the export already contains the schema, so
skip step 3). A bad service worker is replaced by deploying a fixed `sw.js` (it is served `no-cache`).

## 9. Later upgrades

`git pull`, `npm ci`, `npm run check`, `npm run db:migrate:remote` (only applies new files), `npm run deploy`. Never
repeat step 2.
