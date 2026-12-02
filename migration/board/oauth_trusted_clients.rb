# Board sign-in: skip Doorkeeper's "Authorization required" screen for our own
# first-party OAuth app - the one whose redirect is the board (path /board/, see
# migration/scripts/004-board-oauth-app.sh). Other OAuth apps still ask.
# Only admins can create OAuth apps, so a redirect to /board/ is ours.
#
# Optional: ZAMMAD_OAUTH_TRUSTED_CLIENT_IDS (comma-separated client ids) trusts
# more apps. BOARD_PATH changes the board's path (default /board/).
#
# Zammad leaves Doorkeeper's skip_authorization hook unset; this sets it after
# boot. Mounted into the railsserver as a Rails initializer by
# migration/board/compose.yml.

trusted_ids = ENV.fetch('ZAMMAD_OAUTH_TRUSTED_CLIENT_IDS', '').split(',').map(&:strip).reject(&:empty?)
board_path  = ENV['BOARD_PATH'].presence || '/board/'

Rails.application.config.after_initialize do
  # Doorkeeper calls this with instance_exec([resource_owner, client]).
  Doorkeeper.config.instance_variable_set(
    :@skip_authorization,
    proc do |_resource_owner, client|
      app = client&.application
      next false if !app

      trusted_ids.include?(app.uid) ||
        app.redirect_uri.to_s.split.any? { |u| (URI(u).path rescue nil) == board_path }
    end
  )
end
