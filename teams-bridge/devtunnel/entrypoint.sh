#!/bin/sh
# Hosts a Microsoft dev tunnel to the Teams bridge, so Teams can reach it.
#
#   (no arguments)  host the tunnel; it is created on the first run and its id
#                   is kept in the volume, so the public URL stays the same
#   login           sign in once with a device code (Microsoft or Entra account)
#   url             print the bot's messaging endpoint
#   anything else   passed to the devtunnel CLI, e.g. "user show", "list"
set -e

PORT=3978
TARGET="${TUNNEL_TARGET:-teams-bridge:3978}"
ID_FILE="$HOME/.devtunnel-id"

endpoint() {
  url="$(devtunnel show "$1" --json 2>/dev/null | grep -o "https://[^\"]*devtunnels\.ms[^\"]*" | grep -- "-$PORT\." | head -n 1)"
  [ -n "$url" ] && echo "${url%/}/api/messages" || echo "(not known yet)"
}

case "${1:-}" in
  login) exec devtunnel user login --use-device-code-auth ;;
  url)
    [ -s "$ID_FILE" ] || { echo "No tunnel yet: start the devtunnel service first." >&2; exit 1; }
    endpoint "$(cat "$ID_FILE")"; exit 0 ;;
  "") ;;
  *) exec devtunnel "$@" ;;
esac

if devtunnel user show --json 2>/dev/null | grep -q 'Not logged in'; then
  echo "Not signed in to dev tunnels. Run once:  docker compose run --rm devtunnel login" >&2
  exit 1
fi

ID="$(cat "$ID_FILE" 2>/dev/null || true)"
if [ -z "$ID" ] || ! devtunnel show "$ID" >/dev/null 2>&1; then
  echo "Creating a new tunnel..."
  ID="$(devtunnel create --allow-anonymous --description "Zammad Teams bridge" --json \
        | sed -n 's/.*"tunnelId" *: *"\([^"]*\)".*/\1/p' | head -n 1)"
  [ -n "$ID" ] || { echo "Could not read the new tunnel's id." >&2; exit 1; }
  devtunnel port create "$ID" --port-number "$PORT" >/dev/null
  echo "$ID" > "$ID_FILE"
fi

# devtunnel forwards to localhost:$PORT; pass that on to the bridge.
socat "TCP-LISTEN:$PORT,fork,reuseaddr" "TCP:$TARGET" &

echo "Forwarding to $TARGET (nothing listening there yet gives 'Connection refused' below)"
devtunnel host "$ID" &
HOST_PID=$!
trap 'kill $HOST_PID 2>/dev/null' TERM INT

# The public URL is only known once the tunnel is hosted.
for _ in $(seq 1 30); do
  url="$(endpoint "$ID")"
  case "$url" in https://*) echo; echo "Bot messaging endpoint:  $url"; echo; break ;; esac
  sleep 2
done
wait $HOST_PID
