# Serving the board from Zammad's nginx

The board is served at `/desktop/board/` by the `zammad-nginx` container and is
the start page: a bare visit to the site (`/`, no `#route`) opens the board.
Zammad's own pages (`/#dashboard`, `/#ticket/zoom/1`, `/desktop/...`) are
unchanged.

- `nginx-start.sh` replaces the nginx container's entrypoint. It inserts
  `nginx-board.conf` into Zammad's nginx template, then runs Zammad's own
  entrypoint, which turns the template into the live config.
- `nginx-board.conf` serves the build (mounted at `/opt/board`) and adds
  `landing.js` to Zammad's start page (`/`) with `sub_filter`. It's a separate
  file because Zammad's Content-Security-Policy blocks inline scripts.
- `../public/landing.js` does the redirect in the browser, because nginx can't
  see the `#route` part of an address.

The board lives under `/desktop/` on purpose: when Zammad sends someone who isn't
logged in to its login page, it picks the new (desktop) login page over the
classic one only when the request came from a `/desktop/...` page.

## Sign-in

The board signs in through Zammad's OAuth provider (`/oauth/authorize`), so
after logging in (password or SSO) Zammad sends the browser back to the board.

1. Register the board as an OAuth app in Zammad (once per instance):

   ```sh
   docker compose exec zammad-railsserver bundle exec rails r '
     a = Doorkeeper::Application.create!(name: "Focus board", scopes: "full", confidential: false,
           redirect_uri: "https://support.focusfinance.bi/desktop/board/")
     puts a.uid'
   ```

2. Put the printed id into `VITE_OAUTH_CLIENT_ID` (in `board/.env.production`)
   and into `ZAMMAD_OAUTH_TRUSTED_CLIENT_IDS` in the repo's `.env`. The second
   one skips Zammad's "Authorize" screen; see `migration/board/compose.yml`.

## Build and start

```sh
cd board
BOARD_BASE=/desktop/board/ npm run build      # writes board/dist
cd ..
docker compose up -d zammad-nginx zammad-railsserver
```

`migration/board/compose.yml` (added to `COMPOSE_FILE` in `.env`) mounts
`board/deploy` and `board/dist` into the nginx container. After a rebuild of
the board, nginx serves the new files right away, so no restart is needed.
