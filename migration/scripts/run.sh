#!/usr/bin/env bash
# Runs the migrations now, by hand. `docker compose up` already runs them all
# (zammad-migrate in migration/compose.yml); this is for re-running some.
#
#   migration/scripts/run.sh          all
#   migration/scripts/run.sh 002 003  only these numbers
set -euo pipefail
cd "$(dirname "$0")/../.."

# Hide Rails' boot log lines and compose's unset-variable warnings.
docker compose run --rm --no-deps -e MIGRATIONS="$*" zammad-migrate 2>&1 \
  | grep -Ev '^[IWD], \[|level=warning'
exit "${PIPESTATUS[0]}"
