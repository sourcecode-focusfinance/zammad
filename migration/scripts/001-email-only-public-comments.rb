# 001 - Email only, public comments
#
# - Deactivates every ticket article type except "email" and "note" (comments).
#   "chat" is left to 002 (on when the Teams bridge is set up).
# - Limits the "new ticket" screen to the email type and makes it the default.
# - Makes new comments (notes) public instead of internal by default.
#
# Idempotent: safe to run again.

KEEP_ARTICLE_TYPES = %w[email note].freeze
LEFT_TO_OTHERS     = %w[chat].freeze

Ticket::Article::Type.find_each do |type|
  next if LEFT_TO_OTHERS.include?(type.name)

  active = KEEP_ARTICLE_TYPES.include?(type.name)
  next if type.active == active

  type.update!(active: active)
  puts "article type #{type.name.inspect}: #{active ? 'enabled' : 'disabled'}"
end

{
  'ui_ticket_create_available_types'          => ['email-out'],
  'ui_ticket_create_default_type'             => 'email-out',
  'ui_ticket_zoom_article_note_new_internal'  => false,
}.each do |name, value|
  next if Setting.get(name) == value

  Setting.set(name, value)
  puts "setting #{name}: #{value.inspect}"
end

puts '001 done'
