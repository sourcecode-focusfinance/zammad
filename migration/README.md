# Instance migrations

Changes this Zammad instance needs on top of the stock images, kept in Git.
Secrets stay out of Git: every `.env` (and `.env.*`) in this folder is ignored.

- `scripts/` - numbered, idempotent scripts that change Zammad's data and
  settings. Run them with `migration/scripts/run.sh` (all) or
  `migration/scripts/run.sh 002` (one). Their secrets go in `scripts/.env`.
- `board/` - what the board needs from Zammad itself: `compose.yml` (add it to
  `COMPOSE_FILE` in the repo's `.env`) and `oauth_trusted_clients.rb`, which
  skips the "Authorize" screen when signing in through the board.

Relative paths in compose files resolve against the folder of
`docker-compose.yml`, so refer to files here as `./migration/...`.
