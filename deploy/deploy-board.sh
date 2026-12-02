#!/usr/bin/env bash
#
# Builds the board and copies the files to where nginx serves them.
#
#   deploy/deploy-board.sh                          build, copy to /var/www/support-board
#   deploy/deploy-board.sh user@host:/var/www/support-board   same, over ssh (rsync)
#
# BOARD_BASE overrides the URL path (default /board/); keep it in line with
# deploy/nginx-board.conf.

set -euo pipefail
cd "$(dirname "$0")/../board"

TARGET="${1:-/var/www/support-board}"

npm ci
npm run build

# --delete drops files of the previous build; index.html last, so nobody gets
#   a page that points at assets which are not there yet.
rsync -a --delete --exclude index.html dist/ "$TARGET/"
rsync -a dist/index.html "$TARGET/index.html"
echo "board deployed to $TARGET"
