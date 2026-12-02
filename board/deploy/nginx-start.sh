#!/usr/bin/env bash
# Entry point for Zammad's nginx container: adds the board's locations to
# Zammad's nginx template, then starts Zammad's own entrypoint, which turns the
# template into the live config (ports, scheme, upstream hosts).
set -euo pipefail

template=/opt/zammad/contrib/nginx/zammad.conf
snippet="$(dirname "$0")/nginx-board.conf"

if ! grep -q 'Focus board' "$template"; then
  awk -v snip="$snippet" '
    /^  location \/ \{/ && !done { while ((getline line < snip) > 0) print line; done = 1 }
    { print }
  ' "$template" > /tmp/zammad.conf
  cat /tmp/zammad.conf > "$template"
fi

exec /opt/zammad/bin/docker-entrypoint "$@"
