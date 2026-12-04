# 004 - Colors for medium and low priority
#
# Zammad ships with a color for high priority ("high-priority") and low priority
# ("low-priority"), none for normal. This gives medium/normal "medium-priority"
# and makes sure low has its color. The board (board/src/board.css) turns them
# into the bar on a ticket's card; Zammad's own pages don't know
# "medium-priority" and keep showing it in their default color.
#
# Only fills in missing colors: one picked in Zammad's admin stays.
# Idempotent: safe to run again.

COLORS = {
  /medium|normal/i => 'medium-priority',
  /low/i           => 'low-priority',
}.freeze

Ticket::Priority.find_each do |priority|
  next if priority.ui_color.present?

  color = COLORS.find { |name, _| priority.name.match?(name) }&.last
  next if !color

  priority.update!(ui_color: color)
  puts "priority #{priority.name.inspect}: color #{color}"
end

puts '004 done'
