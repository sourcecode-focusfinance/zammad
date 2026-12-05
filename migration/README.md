# Instance migrations

This instance's additions to the stock Zammad stack, kept in Git and applied by
`docker compose up`.

Production: this repo is the `zammad/` submodule of the `tools` repo, whose root
`docker-compose.yml` includes `compose.yml` here and `teams-bridge/compose.yml`,
and whose GitHub Actions deploy runs it on every push to `tools`' `main` (bump
the submodule there to deploy). Locally: list them in `COMPOSE_FILE` instead.

## What runs

`compose.yml` (in `COMPOSE_FILE`) adds:

| Service / part | When | What |
| --- | --- | --- |
| `zammad-migrate` | every `up`, once Zammad's own `zammad-init` is done | runs `scripts/NNN-*.rb` in order, then exits |
| `zammad-board-build` | every `up` | builds `board/` into the `board-dist` volume, then exits |
| `zammad-nginx` | always | Zammad, plus the board at `/board`; the bare domain opens the board (`nginx/`, `board/public/landing.js`) |
| `initializers/` | every Zammad boot (railsserver, scheduler, websocket) | board sign-in without "Authorize"; email links to the board |

Scripts (`scripts/`), all idempotent:
- `001` - email only, public comments.
- `002` - live chat and the agent account the Teams bridge logs in as
  (skipped without `TEAMS_BRIDGE_EMAIL` / `TEAMS_BRIDGE_PASSWORD`).
- `003` - the board's OAuth app, client id `focus-board`, redirect from Zammad's
  `http_type` + `fqdn`.
- `004` - colors for medium and low priority (the bar on the board's cards).
- `005` - the "Board" overview: the tickets the board shows, for agents and customers.
- `006` - repeating tickets (the board's "Repeat" row, under Reminder): ticket fields
  `repeat_days` (weekly), `repeat_months` + `repeat_start` (every 1-6 months or every
  year, from a date) and `repeat_time` (shown to agents), `repeat_next_at` and
  `repeated_from` (hidden), the agent `repeat-bot` and its API token, the webhook and
  scheduler "Repeat: create next ticket". Once a repeating ticket is Done, the next one
  is created at the first chosen day and time after that. After it adds the fields,
  restart `zammad-railsserver`, `zammad-scheduler` and `zammad-websocket`.
- `007` - deadline: ticket field `deadline` (a date, shown to agents), the board's
  "Deadline" row and the "Due" label on cards (amber; red once passed). After it adds
  the field, restart the same three services.

Initializers (`initializers/`):
- `board_oauth.rb` - no "Authorize" screen for the `focus-board` app.
- `board_email_links.rb` - notification emails get an "Open ticket" button to
  the board. Rewritten on every boot, so recreated containers have it too.
- `repeat_tickets.rb` - for repeating tickets (script `006`): computes when the next
  ticket is due, and copies the text, checklist, tags and schedule to it.

Checking on it:

```sh
docker compose ps -a                        # one-shots: "Exited (0)" is fine
docker compose logs zammad-migrate          # what the scripts did
docker compose logs zammad-board-build
migration/scripts/run.sh [002 003]          # re-run (some of) the scripts now
```

Neither one-shot blocks Zammad: if one fails, Zammad stays up and the service
shows a non-zero exit code.

## Settings: the repo's `.env`

The only settings file. It holds secrets: never commit it. For a GitHub secret,
`deploy/print-envs.sh` prints it. Compose passes each container only what it
needs. If a value contains `$`, write `$$` or put the value in single quotes.

```ini
# Zammad (see .env.dist for all options)
TZ=Africa/Bujumbura
ZAMMAD_FQDN=support.focusfinance.bi
ZAMMAD_HTTP_TYPE=https
NGINX_SERVER_SCHEME=https
POSTGRES_PASS=...
# COMPOSE_FILE=...  locally only, see below

# Teams bridge: the Zammad account it logs in as (002 creates it)
TEAMS_BRIDGE_EMAIL=...
TEAMS_BRIDGE_PASSWORD=...
TEAMS_BRIDGE_ZAMMAD_ORIGIN=https://support.focusfinance.bi
# Teams bridge: Azure app registration of the bot
TEAMS_BOT_CLIENT_ID=...
TEAMS_BOT_CLIENT_SECRET=...
TEAMS_BOT_TENANT_ID=...

# Optional
# TEAMS_NOTIFY_TAG_ID=...  TEAMS_NOTIFY_TAG_NAME=Support   Teams tag @mentioned on new chats
# TEAMS_AWAY_AFTER_SECONDS=120  TEAMS_AWAY_IDLE_SECONDS=120  TEAMS_PRESENCE_CHECK=true
# TEAMS_DEFAULT_LANGUAGE=en  TEAMS_GREETING=on  TEAMS_START_ONLINE=true  TEAMS_TICKET_GROUP=Users
# TEAMS_BRIDGE_SEATS=20  TEAMS_BRIDGE_GROUP=Users       chat seats / transcript group (002)
# BOARD_URL=http://localhost:8080/board                 when fqdn isn't this machine's address
```

`COMPOSE_FILE` is for running this folder on its own (locally). Production runs
from `tools`, which ignores it; if you do set it next to an override, name
`docker-compose.override.yml` too: once set, Compose no longer loads it by itself.

## First deploy (production, through `tools`)

1. Back up the database (`docker compose exec -T zammad-postgresql pg_dump ...`).
2. Add the settings above to `zammad/.env` on the server (`/srv/tools/zammad/.env`).
3. In `tools`: bump the `zammad` submodule and push to `main`. The deploy copies
   everything, adds the `/api/messages` vhost rule and restarts the Zammad services.
4. Azure Bot: messaging endpoint `https://<host>/api/messages`.
5. In the Teams channel: post `@Live Chat setup` (the bridge's state starts empty).

Relative paths in compose files resolve against the folder of
`docker-compose.yml`, so files here are `./migration/...`.
