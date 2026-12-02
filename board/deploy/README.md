# Serving the board from Zammad's nginx

The board is served at `/board/` by the `zammad-nginx` container. Everything
else, the start page `/` included, is Zammad as usual.

- `nginx-start.sh` replaces the nginx container's entrypoint. It inserts
  `nginx-board.conf` into Zammad's nginx template, then runs Zammad's own
  entrypoint, which turns the template into the live config.
- `nginx-board.conf` serves the build (mounted at `/opt/board`).

Someone who isn't logged in gets Zammad's classic login page (Zammad picks the
new one only for `/desktop/...` pages); after logging in they come back to the board.

## Sign-in

The board signs in through Zammad's OAuth provider (`/oauth/authorize`), so
after logging in (password or SSO) Zammad sends the browser back to the board.

Run `migration/scripts/run.sh 004` once per instance (again any time, it's
idempotent). It creates or fixes the board's OAuth app in Zammad, with the redirect
built from Zammad's own settings, and writes its client id to `board/.env.local`
for the build. Zammad then skips its "Authorize" screen for that app
(`migration/board/oauth_trusted_clients.rb`), no id to copy anywhere.

If Zammad's `fqdn` setting isn't this machine's address (e.g. a local copy of
production), set `BOARD_URL=http://localhost:8080/board/` in `migration/scripts/.env`.

## Build and start

```sh
cd board
npm run build      # writes board/dist (served at /board/)
cd ..
docker compose up -d zammad-nginx zammad-railsserver
```

`migration/board/compose.yml` (added to `COMPOSE_FILE` in `.env`) mounts
`board/deploy` and `board/dist` into the nginx container. After a rebuild of
the board, nginx serves the new files right away, so no restart is needed.
