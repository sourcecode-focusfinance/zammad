# 005 - The overview the board gets its tickets from
#
# The board (board/) shows what is in the user's overviews. Zammad's own leave
# some tickets out (closed ones, ones assigned to colleagues); "Board" has them
# all except merged ones, for agents and customers. Zammad still limits it to the
# groups the user has "overview" access to, plus the tickets they are customer of.
#
# Only creates it if missing (found by its link, so it can be renamed): changes
# made in Zammad's admin stay. Don't want it? Set it inactive; deleted, it comes back.
# Idempotent: safe to run again.

LINK = 'board'.freeze

if Overview.exists?(link: LINK)
  puts "overview #{LINK.inspect}: already there"
else
  UserInfo.current_user_id ||= 1
  hidden = Ticket::State.joins(:state_type).where(ticket_state_types: { name: %w[merged removed] }).pluck(:id)

  Overview.create!(
    name:      'Board',
    link:      LINK,
    prio:      Overview.maximum(:prio).to_i + 10, # last: the board orders its cards by overview
    role_ids:  Role.with_permissions(%w[ticket.agent ticket.customer]).pluck(:id),
    condition: { 'ticket.state_id' => { operator: 'is not', value: hidden.map(&:to_s) } },
    order:     { by: 'updated_at', direction: 'DESC' }, # Zammad caps overviews: keep the newest
    view:      {
      d:                 %w[title customer group state owner updated_at],
      s:                 %w[title customer group state owner updated_at],
      m:                 %w[number title customer group state owner updated_at],
      view_mode_default: 's',
    },
  )
  puts "overview #{LINK.inspect}: created"
end

puts '005 done'
