# 007 - Deadline (the board's "Deadline" row, and the "Due" label on cards)
#
# A ticket field `deadline` (a date), shown to agents in Zammad's forms and on the
# board. The board labels a card "Due <date>" when it has one: amber, red once the
# date has passed (unless the ticket is Done).
#
# Creates the field if it is missing; changes made in Zammad's admin stay. Adding it
# changes the database: then restart Zammad's app services (the script says so):
#   docker compose restart zammad-railsserver zammad-scheduler zammad-websocket
# Idempotent: safe to run again.

UserInfo.current_user_id ||= 1

agents_see = {
  'create_middle' => { 'ticket.agent' => { shown: true, required: false, item_class: 'column' } },
  'edit'          => { 'ticket.agent' => { shown: true, required: false } },
}

unless ObjectManager::Attribute.get(object: 'Ticket', name: 'deadline')
  ObjectManager::Attribute.add(
    object: 'Ticket', name: 'deadline', display: 'Deadline', data_type: 'date', position: 900,
    screens: agents_see, active: true, editable: true, created_by_id: 1, updated_by_id: 1,
    data_option: { future: true, past: true, diff: nil, default: nil, null: true },
  )
end

missing = !Ticket.column_names.include?('deadline')
if missing || ObjectManager::Attribute.where(to_create: true).or(ObjectManager::Attribute.where(to_migrate: true)).exists?
  ObjectManager::Attribute.migration_execute
  Ticket.reset_column_information
  puts 'ticket field added: deadline. Restart zammad-railsserver, zammad-scheduler and zammad-websocket.'
else
  puts 'ticket field deadline: already there'
end
