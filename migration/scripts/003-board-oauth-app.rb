# 003 - OAuth app the board signs in through
#
# Finds the board's OAuth app (by name, or by a redirect to .../board/), creates
# it if there is none, and makes it what the board needs:
#   - client id "focus-board", the id the board is built with (board/src/api.js)
#   - redirect to the board (with and without the trailing slash), built from
#     Zammad's own settings (http_type + fqdn), added next to any redirects the
#     app already has (e.g. the dev server)
#   - public client (no secret: the board runs in the browser), scope "full"
# migration/initializers/board_oauth.rb then skips the "Authorize" screen for it.
#
# Optional (repo .env):
#   BOARD_URL             board address (default: <http_type>://<fqdn>/board)
#   BOARD_OAUTH_APP_NAME  app name (default: "Focus Finance Support Board")
#
# Idempotent: safe to run again.

CLIENT_ID = 'focus-board'

name = ENV['BOARD_OAUTH_APP_NAME'].presence || 'Focus Finance Support Board'
url  = (ENV['BOARD_URL'].presence || '#{config.http_type}://#{config.fqdn}/board')
         .gsub('#{config.http_type}', Setting.get('http_type').to_s)
         .gsub('#{config.fqdn}', Setting.get('fqdn').to_s)
url  = url.chomp('/')
path = URI(url).path

board_redirect = ->(app) { app.redirect_uri.to_s.split.any? { |u| (URI(u).path rescue nil)&.chomp('/') == path } }

app = Doorkeeper::Application.find_by(uid: CLIENT_ID) ||
      Doorkeeper::Application.find_by(name: name) ||
      Doorkeeper::Application.all.find(&board_redirect) ||
      Doorkeeper::Application.new(name: name)

was_new   = app.new_record?
redirects = (app.redirect_uri.to_s.split | [url, "#{url}/"]).join("\n")
app.assign_attributes(uid: CLIENT_ID, redirect_uri: redirects, confidential: false, scopes: 'full')

if app.changed?
  # Doorkeeper wants HTTPS redirects. Plain http is let through only when every
  #   http address is localhost (a local copy); anything else must pass as usual.
  local_http = app.redirect_uri.split.reject { |u| u.start_with?('https://') }
  if local_http.any? && local_http.all? { |u| %w[localhost 127.0.0.1].include?(URI(u).host) }
    app.save!(validate: false)
  else
    app.save!
  end
  changes = app.saved_changes.keys - %w[updated_at created_at id secret]
  puts "#{was_new ? 'created' : 'updated'} OAuth app #{app.name.inspect} (#{changes.join(', ')})"
end

puts "003 done (client id #{app.uid}, redirects: #{app.redirect_uri.split.join(' ')})"
