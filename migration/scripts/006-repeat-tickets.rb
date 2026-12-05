# 006 - Repeating tickets (the board's "Repeat" row, under Reminder)
#
# A ticket repeats on chosen weekdays at a time: once it is Done, the next ticket is
# created at the first of those times after that. Set up here:
#   - ticket fields repeat_days (Monday … Sunday, several), repeat_months (every 1 … 6
#     months or every year, from the date in repeat_start, which wins over the days) and
#     repeat_time ("09:00"), shown to agents in Zammad's forms and on the board; repeat_next_at (when the
#     next ticket is due) and repeated_from (the previous ticket's number), hidden;
#   - the agent repeat-bot and its API token, which the webhook acts as;
#   - the webhook "Repeat: create next ticket": creates the next ticket through
#     Zammad's own API (title, group, customer, owner, priority, repeated_from);
#   - the scheduler of the same name: every 10 minutes, calls the webhook for Done
#     tickets whose repeat_next_at comes before the next run (overdue ones included),
#     so a ticket due at 09:00 is created between about 08:50 and 09:00.
# migration/initializers/repeat_tickets.rb computes repeat_next_at and, when the next
# ticket is created, copies the schedule, text, checklist and tags and moves the
# schedule from the previous ticket to it.
#
# Creates what is missing; changes made in Zammad's admin stay. Adding the ticket
# fields changes the database: then restart Zammad's app services (the script says so):
#   docker compose restart zammad-railsserver zammad-scheduler zammad-websocket
# Idempotent: safe to run again. Each run also gives repeat-bot access to new groups.

UserInfo.current_user_id ||= 1
NAME = 'Repeat: create next ticket'.freeze

# ----- ticket fields ---------------------------------------------------------------
agents_see = {
  'create_middle' => { 'ticket.agent' => { shown: true, required: false, item_class: 'column' } },
  'edit'          => { 'ticket.agent' => { shown: true, required: false } },
}
days = [%w[mon Monday], %w[tue Tuesday], %w[wed Wednesday], %w[thu Thursday], %w[fri Friday], %w[sat Saturday], %w[sun Sunday]]
fields = {
  'repeat_days'    => { display: 'Repeat on', data_type: 'multiselect', position: 901, screens: agents_see,
                        data_option: { options: days.map { |value, name| { value: value, name: name } }, customsort: 'on',
                                       default: [], null: true, translate: true, relation: '' } },
  'repeat_time'    => { display: 'Repeat at', data_type: 'input', position: 902, screens: agents_see,
                        data_option: { type: 'text', maxlength: 5, default: '', null: true, placeholder: '09:00' } },
  'repeat_next_at' => { display: 'Next repeat', data_type: 'datetime', position: 903, screens: {},
                        data_option: { future: true, past: true, diff: nil, default: nil, null: true } },
  'repeated_from'  => { display: 'Repeated from', data_type: 'input', position: 904, screens: {},
                        data_option: { type: 'text', maxlength: 50, default: '', null: true } },
  'repeat_months'  => { display: 'Repeat every', data_type: 'select', position: 905, screens: agents_see,
                        data_option: { options: [['1', 'Month'], ['2', '2 months'], ['3', '3 months'], ['4', '4 months'],
                                                 ['5', '5 months'], ['6', '6 months'], ['12', 'Year']]
                                         .map { |value, name| { value: value, name: name } },
                                       customsort: 'on', default: '', null: true, nulloption: true, translate: true } },
  'repeat_start'   => { display: 'Repeat from', data_type: 'date', position: 906, screens: agents_see,
                        data_option: { future: true, past: true, diff: nil, default: nil, null: true } },
}
missing = fields.keys - Ticket.column_names
fields.each do |name, spec|
  next if ObjectManager::Attribute.get(object: 'Ticket', name: name)

  ObjectManager::Attribute.add(spec.merge(object: 'Ticket', name: name, active: true, editable: true,
                                          created_by_id: 1, updated_by_id: 1))
end
if missing.any? || ObjectManager::Attribute.where(to_create: true).or(ObjectManager::Attribute.where(to_migrate: true)).exists?
  ObjectManager::Attribute.migration_execute
  Ticket.reset_column_information
  puts "ticket fields added: #{missing.join(', ')}. Restart zammad-railsserver, zammad-scheduler and zammad-websocket."
else
  puts 'ticket fields: already there'
end

# ----- the user the webhook acts as --------------------------------------------------
bot = User.find_by(login: 'repeat-bot') || User.create!(
  login: 'repeat-bot', firstname: 'Repeat', lastname: 'Bot', email: '', active: true,
  roles: Role.where(name: 'Agent'),
)
# create + read on every group (new ones too): enough to create tickets, and keeps the
# bot out of owner lists
bot.group_names_access_map = Group.all.to_h { |g| [g.name, %w[create read]] }
bot.save!

token = Token.find_by(user: bot, name: 'Repeat webhook', action: 'api') || Token.create!(
  user: bot, name: 'Repeat webhook', action: 'api', persistent: true, preferences: { permission: ['ticket.agent'] },
)

# ----- webhook -----------------------------------------------------------------------
payload = <<~'JSON'
  {
    "title": "#{ticket.title}",
    "group_id": "#{ticket.group_id}",
    "customer_id": "#{ticket.customer_id}",
    "owner_id": "#{ticket.owner_id}",
    "priority_id": "#{ticket.priority_id}",
    "repeated_from": "#{ticket.number}"
  }
JSON
hook = Webhook.find_by(name: NAME) || Webhook.create!(
  name: NAME, endpoint: "http://zammad-nginx:#{ENV['NGINX_PORT'].presence || 8080}/api/v1/tickets", http_method: 'post', ssl_verify: false,
  customized_payload: true, custom_payload: payload, active: true, bearer_token: token.token,
  note: 'Used by the scheduler "Repeat: create next ticket": creates the next ticket of a repeating chain (migration/scripts/006).',
)
hook.update!(bearer_token: token.token) if hook.bearer_token != token.token # token was renewed

# ----- scheduler ---------------------------------------------------------------------
if Job.exists?(name: NAME)
  puts "scheduler #{NAME.inspect}: already there"
else
  every = ->(keys) { keys.to_h { |k| [k, true] } }
  done  = Ticket::State.where(state_type: Ticket::StateType.where(name: 'closed')).pluck(:id).map(&:to_s)
  Job.create!(
    name: NAME, object: 'Ticket', active: true, disable_notification: true,
    timeplan: { days: every.(%w[Mon Tue Wed Thu Fri Sat Sun]), hours: every.((0..23).map(&:to_s)),
                minutes: every.(%w[0 10 20 30 40 50]) },
    condition: { 'ticket.state_id'       => { operator: 'is', value: done },
                 # due before the next run (every 10 min), overdue ones too: tickets come up to 10 min early
                 'ticket.repeat_next_at' => { operator: 'till (relative)', value: '10', range: 'minute' } },
    perform: { 'notification.webhook' => { webhook_id: [hook.id.to_s] } },
    note: 'Creates the next ticket of a repeating chain once its time has come (migration/scripts/006).',
  )
  puts "scheduler #{NAME.inspect}: created"
end
