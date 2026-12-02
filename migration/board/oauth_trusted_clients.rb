# Board sign-in: skip Doorkeeper's "Authorization required" screen for our own
# first-party OAuth apps, listed by client id (uid) in
# ZAMMAD_OAUTH_TRUSTED_CLIENT_IDS (comma-separated). Other OAuth apps still ask.
#
# Zammad leaves Doorkeeper's skip_authorization hook unset; this sets it after
# boot. Mounted into the railsserver as a Rails initializer by
# migration/board/compose.yml.

trusted = ENV.fetch('ZAMMAD_OAUTH_TRUSTED_CLIENT_IDS', '').split(',').map(&:strip).reject(&:empty?)

if trusted.any?
  Rails.application.config.after_initialize do
    # Doorkeeper calls this with instance_exec([resource_owner, client]).
    Doorkeeper.config.instance_variable_set(
      :@skip_authorization,
      proc { |_resource_owner, client| trusted.include?(client&.application&.uid) }
    )
  end
end
