#!/usr/bin/env bash
# Runs the numbered scripts in this folder, in order: NNN-*.rb inside the
# railsserver container (rails runner), NNN-*.sh on this machine.
#
#   ./run.sh          run all scripts
#   ./run.sh 001 003  run only the given numbers
#
# Variables in migration/scripts/.env (KEY=value lines, not committed) are passed
# into the container, so scripts can read secrets with ENV['KEY'].
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
compose_dir="$(cd "$here/../.." && pwd)"
service="zammad-railsserver"

cd "$compose_dir"

shopt -s nullglob
scripts=()
if [ $# -gt 0 ]; then
  for n in "$@"; do
    match=( "$here"/"$n"-*.rb "$here"/"$n"-*.sh )
    [ ${#match[@]} -gt 0 ] || { echo "no script numbered $n" >&2; exit 1; }
    scripts+=( "${match[@]}" )
  done
else
  # .rb and .sh together, in number order.
  while IFS= read -r f; do scripts+=( "$f" ); done \
    < <(printf '%s\n' "$here"/[0-9][0-9][0-9]-*.rb "$here"/[0-9][0-9][0-9]-*.sh | sort)
fi
shopt -u nullglob

env_args=()
if [ -f "$here/.env" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    env_args+=( -e "$line" )
  done < "$here/.env"
fi

for script in "${scripts[@]}"; do
  name="$(basename "$script")"
  echo "==> $name"
  if [[ "$name" == *.sh ]]; then
    bash "$script" || { echo "!! $name failed" >&2; exit 1; }
    continue
  fi
  # Hide Rails' boot log lines and compose's unset-variable warnings.
  if ! docker compose exec -T ${env_args[@]+"${env_args[@]}"} "$service" bundle exec rails runner - < "$script" 2>&1 \
      | grep -Ev '^[IWD], \[|level=warning'; then
    status=("${PIPESTATUS[@]}")
    if [ "${status[0]}" -ne 0 ]; then
      echo "!! $name failed (exit ${status[0]})" >&2
      exit "${status[0]}"
    fi
  fi
done
