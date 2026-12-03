# Board sign-in: skip Doorkeeper's "Authorization required" screen for the
# board's own OAuth app (client id "focus-board", set up by
# migration/scripts/003-board-oauth-app.rb). Other OAuth apps still ask.
#
# Zammad leaves Doorkeeper's skip_authorization hook unset; this sets it after
# boot. migration/compose.yml mounts this folder into Rails' initializers.

Rails.application.config.after_initialize do
  next if !defined?(Doorkeeper)

  # Doorkeeper calls this with instance_exec([resource_owner, client]).
  Doorkeeper.config.instance_variable_set(
    :@skip_authorization,
    proc { |_resource_owner, client| client&.application&.uid == 'focus-board' }
  )
end
