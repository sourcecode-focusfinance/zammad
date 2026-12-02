# 002 - Live chat for the Teams bridge
#
# - Turns Zammad live chat on, and the "chat" article type back on (001 turned it off).
# - Creates or updates the agent account the Teams bridge logs in as. Website
#   visitors see its name ("Support") when someone picks up their chat.
# - Puts that account on duty for every active chat topic and gives it enough
#   seats for the whole Teams team (several chats at once).
#
# Needs in the repo's .env (skipped without them, i.e. no Teams bridge):
#   TEAMS_BRIDGE_EMAIL     login / email of the account
#   TEAMS_BRIDGE_PASSWORD  its password; the bridge logs in with the same two
# Optional:
#   TEAMS_BRIDGE_SEATS     concurrent chats (default 20)
#   TEAMS_BRIDGE_GROUP     group for chat transcripts turned into tickets (default "Users")
#
# Idempotent: safe to run again.

email    = ENV['TEAMS_BRIDGE_EMAIL'].presence
password = ENV['TEAMS_BRIDGE_PASSWORD'].presence
if !email || !password
  puts '002 skipped: TEAMS_BRIDGE_EMAIL / TEAMS_BRIDGE_PASSWORD not set'
  return
end
seats    = (ENV['TEAMS_BRIDGE_SEATS'].presence || 20).to_i
group_name = ENV['TEAMS_BRIDGE_GROUP'].presence || 'Users'
group      = Group.find_by(name: group_name) or
  abort("group #{group_name.inspect} doesn't exist: set TEAMS_BRIDGE_GROUP in .env to one of " \
        "#{Group.where(active: true).pluck(:name).map(&:inspect).join(', ')}")

if !Setting.get('chat')
  Setting.set('chat', true)
  puts 'setting chat: true'
end

chat_type = Ticket::Article::Type.find_by!(name: 'chat')
if !chat_type.active
  chat_type.update!(active: true)
  puts 'article type "chat": enabled'
end

UserInfo.current_user_id = 1

user = User.find_by(login: email.downcase) || User.new(login: email)
created = user.new_record?
user.assign_attributes(
  firstname: 'Support',
  lastname:  '',
  email:     email,
  active:    true,
  roles:     [Role.find_by!(name: 'Agent')],
)
user.password = password if created || !PasswordHash.verified?(user.password, password)
user.preferences[:chat] ||= {}
user.preferences[:chat][:active] = Chat.where(active: true).pluck(:id).to_h { |id| [id.to_s, 'on'] }
changed = user.new_record? || user.changed?
user.save!
if user.group_names_access_map != { group.name => ['full'] }
  user.group_names_access_map = { group.name => 'full' }
  changed = true
end
puts "agent #{email}: #{created ? 'created' : 'updated'} (group #{group.name.inspect})" if changed

# Chat::Agent rows are keyed by updated_by_id, which Zammad fills from the
# current user, so they have to be written as the bridge user.
UserInfo.current_user_id = user.id
agent = Chat::Agent.find_by(updated_by_id: user.id) ||
        Chat::Agent.new(active: false, created_by_id: user.id)
if agent.new_record? || agent.concurrent != seats
  agent.concurrent = seats
  agent.save!
  puts "chat seats: #{seats}"
end

puts '002 done'
