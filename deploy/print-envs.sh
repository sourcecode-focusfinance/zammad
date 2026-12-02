#!/usr/bin/env bash
#
# Prints the repo's .env, the stack's only settings file, for pasting into
# GitHub as one multi-line secret (Settings > Secrets and variables > Actions).
#
#   deploy/print-envs.sh          print the values
#   deploy/print-envs.sh --mask   same, values hidden (safe to share / screenshot)
#
# Comments and blank lines are left out. Values pointing at this machine
# (localhost, host.docker.internal, devtunnel) are flagged: production needs its own.

set -euo pipefail
cd "$(dirname "$0")/.."

MASK=false
[[ "${1:-}" == "--mask" ]] && MASK=true

bold=$'\e[1m'; dim=$'\e[2m'; warn=$'\e[33m'; off=$'\e[0m'
[[ -t 1 ]] || { bold=; dim=; warn=; off=; }

[[ -f .env ]] || { echo "no .env here" >&2; exit 1; }

echo "${bold}=== Secret: ZAMMAD_ENV${off}  ${dim}(the repo's .env)${off}"
echo "${dim}----- copy below -----${off}"
while IFS= read -r line || [[ -n "$line" ]]; do
  [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
  if $MASK; then echo "${line%%=*}=****"; else echo "$line"; fi
done < .env
echo "${dim}----- copy above -----${off}"

grep -nE '^[^#]*(localhost|127\.0\.0\.1|host\.docker\.internal|devtunnel)' .env \
  | sed -E "s/=.*//; s/^/${warn}  check for production: line /; s/$/${off}/" || true
