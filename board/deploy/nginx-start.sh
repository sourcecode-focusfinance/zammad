#!/usr/bin/env bash
# Entry point for Zammad's nginx container: adds the board's locations to
# Zammad's nginx template, then starts Zammad's own entrypoint, which turns the
# template into the live config (ports, scheme, upstream hosts).
set -euo pipefail

template=/opt/zammad/contrib/nginx/zammad.conf
snippet="$(dirname "$0")/nginx-board.conf"

# Keep Zammad's original template once, and build from it on every start, so a
#   changed nginx-board.conf takes effect on a plain restart too.
[ -f "$template.orig" ] || cp "$template" "$template.orig"
awk -v snip="$snippet" '
  /^  location \/ \{/ && !done { while ((getline line < snip) > 0) print line; done = 1 }
  { print }
' "$template.orig" > "$template"

exec /opt/zammad/bin/docker-entrypoint "$@"
