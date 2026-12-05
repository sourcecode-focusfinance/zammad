# Repeating tickets: the date math and the copying Zammad can't do by configuration.
#
# A ticket repeats when it has days in repeat_days (mon … sun) and, optionally, a
# time in repeat_time ("09:00", the default). The rest is set up by
# migration/scripts/006-repeat-tickets.rb:
#   1. When such a ticket is Done, this sets repeat_next_at to the first of its days
#      at its time after that moment (Zammad's default time zone). Not Done, or no
#      days: repeat_next_at is empty.
#   2. The scheduler "Repeat: create next ticket" finds Done tickets whose
#      repeat_next_at comes within its next 10 minutes (or has passed) and calls the
#      webhook of the same name, which
#      creates the next ticket (title, group, customer, owner, priority and
#      repeated_from = the previous ticket's number).
#   3. When that ticket is created, this copies the previous ticket's schedule, its
#      first article (as an internal note), its checklist (unchecked) and its tags,
#      and takes the schedule off the previous ticket: the chain goes on with the new
#      one. If the webhook fails, nothing changed, so the scheduler tries again.
#
# Runs in every container that has migration/initializers mounted (railsserver,
# scheduler, websocket: see migration/compose.yml). Does nothing until the fields exist.

module FocusRepeatTickets
  DAYS = %w[sun mon tue wed thu fri sat].freeze # index = Date#wday
  DEFAULT_TIME = [9, 0].freeze

  # The first of `days` at `time` from `from` on (its minute included), in Zammad's default time zone.
  def self.next_run(days, time, from = Time.zone.now)
    days = Array(days).map(&:to_s) & DAYS
    return if days.empty?

    hour, min = time.to_s.strip.match(/\A(\d{1,2}):(\d{2})\z/)&.captures&.map(&:to_i)
    hour, min = DEFAULT_TIME if hour.nil? || hour > 23 || min > 59
    zone = ActiveSupport::TimeZone[Setting.get('timezone_default').presence || 'UTC'] || Time.zone
    now  = from.in_time_zone(zone)
    (0..7).each do |i|
      day = now.to_date + i
      next if days.exclude?(DAYS[day.wday])

      at = zone.local(day.year, day.month, day.day, hour, min)
      return at if at >= now.beginning_of_minute # a time in this very minute still counts
    end
    nil
  end

  module TicketHooks
    extend ActiveSupport::Concern

    included do
      before_save :focus_repeat_schedule
      after_commit :focus_repeat_take_over, on: :create
    end

    private

    def focus_repeat_fields?
      has_attribute?(:repeat_days) && has_attribute?(:repeat_next_at)
    end

    def focus_repeat_schedule
      return if !focus_repeat_fields?

      days = Array(repeat_days).compact_blank
      if days.empty? || state&.state_type&.name != 'closed'
        self.repeat_next_at = nil
      elsif repeat_next_at.nil? || will_save_change_to_state_id? ||
            will_save_change_to_repeat_days? || will_save_change_to_repeat_time?
        self.repeat_next_at = FocusRepeatTickets.next_run(days, repeat_time)
      end
    end

    def focus_repeat_take_over
      return if !focus_repeat_fields? || !has_attribute?(:repeated_from) || repeated_from.blank?

      previous = Ticket.find_by(number: repeated_from)
      return if !previous || previous.id == id

      # After the commit no user is set: act as whoever created this ticket (repeat-bot).
      user_id = created_by_id || 1
      before = UserInfo.current_user_id
      UserInfo.current_user_id = user_id
      # Each step on its own: a failed copy must not stop the chain.
      focus_repeat_step('text') { focus_repeat_copy_article(previous, user_id) }
      focus_repeat_step('checklist') { focus_repeat_copy_checklist(previous) }
      focus_repeat_step('tags') { previous.tag_list.each { |tag| tag_add(tag, user_id) } }
      focus_repeat_step('schedule') do # the chain goes on with this ticket
        update!(repeat_days: previous.repeat_days, repeat_time: previous.repeat_time)
        previous.update!(repeat_days: [], repeat_time: '', repeat_next_at: nil)
      end
    ensure
      UserInfo.current_user_id = before if user_id
    end

    def focus_repeat_step(what)
      yield
    rescue => e
      Rails.logger.error "repeat tickets: copying the #{what} of ##{repeated_from} to ##{number} failed: #{e.class}: #{e.message}"
    end

    def focus_repeat_copy_article(previous, user_id)
      return if articles.exists?

      source = previous.articles.reorder(:id).first
      return if !source

      Ticket::Article.create!(
        ticket_id: id, subject: title, body: source.body, content_type: source.content_type,
        type_id: Ticket::Article::Type.lookup(name: 'note').id,
        sender_id: Ticket::Article::Sender.lookup(name: 'Agent').id,
        internal: true, created_by_id: user_id, updated_by_id: user_id,
      )
    end

    def focus_repeat_copy_checklist(previous)
      source = previous.checklist
      return if !source || checklist

      list = Checklist.create!(ticket: self, name: source.name)
      ids = source.sorted_items.map { |item| list.items.create!(text: item.text, initial_clone: true).id }
      list.update!(sorted_item_ids: ids)
    end
  end
end

Rails.application.config.to_prepare do
  Ticket.include(FocusRepeatTickets::TicketHooks) if !Ticket.include?(FocusRepeatTickets::TicketHooks)
rescue => e
  # Never keep Zammad from starting over this.
  Rails.logger.error "repeat tickets: #{e.class}: #{e.message}"
end
