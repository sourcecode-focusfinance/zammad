#!/usr/bin/env bash
# 004 - OAuth app the board signs in through
#
# Finds the board's OAuth app in Zammad (by name, or by a redirect to .../board/),
# creates it if there is none, and makes it what the board needs:
#   - redirect to the board, built from Zammad's own settings (http_type + fqdn),
#     added next to any redirects the app already has (e.g. the dev server)
#   - public client (no secret: the board runs in the browser), scope "full"
# Then writes its client id to board/.env.local, where the next `npm run build`
# (or `npm run dev`) picks it up. Each machine gets the id of its own Zammad.
#
# Optional in migration/scripts/.env:
#   BOARD_URL             board address (default: <http_type>://<fqdn>/board/)
#   BOARD_OAUTH_APP_NAME  app name (default: "Focus Finance Support Board")
#
# Idempotent: safe to run again.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/../.."

env_value() {
  [ -f "$here/.env" ] && grep -E "^$1=" "$here/.env" | tail -1 | cut -d= -f2- || true
}

# The Ruby part, kept out of $(...) below: bash 3.2 (macOS) misparses a heredoc
#   with quotes inside a command substitution.
read -r -d '' ruby <<'RUBY' || true
name = ENV['BOARD_OAUTH_APP_NAME'].presence || 'Focus Finance Support Board'
url  = (ENV['BOARD_URL'].presence || '#{config.http_type}://#{config.fqdn}/board/')
         .gsub('#{config.http_type}', Setting.get('http_type').to_s)
         .gsub('#{config.fqdn}', Setting.get('fqdn').to_s)
path = URI(url).path

board_redirect = lambda do |app|
  app.redirect_uri.to_s.split.any? { |u| (URI(u).path rescue nil) == path }
end

app = Doorkeeper::Application.find_by(name: name) ||
      Doorkeeper::Application.all.find(&board_redirect) ||
      Doorkeeper::Application.new(name: name)

was_new = app.new_record?
# Add the board's address; keep other redirects already there (e.g. the dev server).
redirects = (app.redirect_uri.to_s.split | [url]).join("\n")
app.assign_attributes(redirect_uri: redirects, confidential: false, scopes: 'full')
if app.changed?
  # Doorkeeper wants HTTPS redirects. Plain http is let through only when every
  #   http address is localhost (a local copy); anything else must pass as usual.
  local_http = app.redirect_uri.split.reject { |u| u.start_with?('https://') }
  if local_http.any? && local_http.all? { |u| %w[localhost 127.0.0.1].include?(URI(u).host) }
    app.save!(validate: false)
  else
    app.save!
  end
  puts "#{was_new ? 'created' : 'updated'} OAuth app #{app.name.inspect} (#{app.saved_changes.keys.excluding('updated_at').join(', ')})"
else
  puts "OAuth app #{app.name.inspect} already set up"
end
puts "redirect: #{app.redirect_uri}"
puts "UID=#{app.uid}"
RUBY

out="$(docker compose exec -T \
  -e BOARD_URL="$(env_value BOARD_URL)" \
  -e BOARD_OAUTH_APP_NAME="$(env_value BOARD_OAUTH_APP_NAME)" \
  zammad-railsserver bundle exec rails runner - 2>&1 <<<"$ruby")" || { echo "$out" >&2; exit 1; }

# Hide Rails' boot log lines and compose's unset-variable warnings.
echo "$out" | grep -Ev '^[IWD], \[|level=warning|^UID='
uid="$(echo "$out" | sed -n 's/^UID=//p' | tail -1)"
[ -n "$uid" ] || { echo "!! no client id in the output" >&2; exit 1; }

# board/.env.local: replace our line, keep anything else in it.
env_file=board/.env.local
touch "$env_file"
grep -v '^VITE_OAUTH_CLIENT_ID=' "$env_file" > "$env_file.tmp" || true
echo "VITE_OAUTH_CLIENT_ID=$uid" >> "$env_file.tmp"
mv "$env_file.tmp" "$env_file"
echo "client id written to $env_file - rebuild the board: (cd board && npm run build)"
