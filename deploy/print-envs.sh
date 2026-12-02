#!/usr/bin/env bash
#
# Prints the stack's .env files, one block per GitHub secret, for pasting into
# GitHub (Settings > Secrets and variables > Actions > New repository secret).
# Each file goes in as ONE multi-line secret; the deploy writes it back as a file.
#
#   deploy/print-envs.sh          print the values
#   deploy/print-envs.sh --mask   same, values hidden (safe to share / screenshot)
#
# Comments and blank lines are left out. Values pointing at this machine
# (localhost, host.docker.internal, ...) are flagged: production needs its own.

set -euo pipefail
cd "$(dirname "$0")/.."

MASK=false
[[ "${1:-}" == "--mask" ]] && MASK=true

# secret name : file : where the deploy puts it on the server
SECRETS=(
  "ZAMMAD_ENV:.env:.env"
  "TEAMS_BRIDGE_ENV:teams-bridge/.env:teams-bridge/.env"
  "ZAMMAD_SCRIPTS_ENV:migration/scripts/.env:migration/scripts/.env"
)

bold=$'\e[1m'; dim=$'\e[2m'; warn=$'\e[33m'; off=$'\e[0m'
[[ -t 1 ]] || { bold=; dim=; warn=; off=; }

for entry in "${SECRETS[@]}"; do
  IFS=: read -r name file target <<<"$entry"

  echo "${bold}=== Secret: ${name}${off}  ${dim}(from ${file}, deployed to ${target})${off}"
  if [[ ! -f "$file" ]]; then
    echo "${warn}  missing: ${file}${off}"; echo; continue
  fi

  echo "${dim}----- copy below -----${off}"
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
    if $MASK; then echo "${line%%=*}=****"; else echo "$line"; fi
  done <"$file"
  echo "${dim}----- copy above -----${off}"

  # Local-only values that must not end up in production as-is.
  grep -nE '^[^#]*(localhost|127\.0\.0\.1|host\.docker\.internal|devtunnel)' "$file" \
    | sed -E "s/=.*//; s/^/${warn}  check for production: line /; s/$/${off}/" || true
  echo
done
