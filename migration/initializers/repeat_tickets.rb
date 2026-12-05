# Repeating tickets: the date math and the copying Zammad can't do by configuration.
#
# A ticket repeats
#   - weekly: on the days in repeat_days (mon … sun), or
#   - every N months: repeat_months ("1" … "6", "12" = every year) counted from the
#     date in repeat_start, on that day of the month (the 31st falls on a shorter
#     month's last day; the months after keep the 31st);
# at the time in repeat_time ("09:00", the default). repeat_months wins over
# repeat_days. The rest is set up by migration/scripts/006-repeat-tickets.rb:
#   1. When such a ticket is Done, this sets repeat_next_at to the first of its dates
#      at its time after that moment (Zammad's default time zone). Not Done, or no
#      schedule: repeat_next_at is empty.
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

  MONTHS = [1, 2, 3, 4, 5, 6, 12].freeze # repeat_months: every N months (12 = every year)

  def self.zone
    ActiveSupport::TimeZone[Setting.get('timezone_default').presence || 'UTC'] || Time.zone
  end

  def self.hour_min(time)
    hour, min = time.to_s.strip.match(/\A(\d{1,2}):(\d{2})\z/)&.captures&.map(&:to_i)
    hour.nil? || hour > 23 || min > 59 ? DEFAULT_TIME : [hour, min]
  end

  def self.months_of(value)
    n = value.to_s.to_i
    MONTHS.include?(n) ? n : nil
  end

  # The ticket's next date and time from `from` on (its minute included), in Zammad's
  # default time zone: every `months` months from `start` if set, else the first of `days`.
  def self.next_run(days, time, from = Time.zone.now, months: nil, start: nil)
    months = months_of(months)
    return next_monthly(months, start, time, from) if months

    days = Array(days).map(&:to_s) & DAYS
    return if days.empty?

    hour, min = hour_min(time)
    zone = self.zone
    now  = from.in_time_zone(zone)
    (0..7).each do |i|
      day = now.to_date + i
      next if days.exclude?(DAYS[day.wday])

      at = zone.local(day.year, day.month, day.day, hour, min)
      return at if at >= now.beginning_of_minute # a time in this very minute still counts
    end
    nil
  end

  # start, start + N months, start + 2N months … : the first not before `from`.
  # Each date counts from `start` (Date#>> keeps the day, or takes the month's last),
  # so a 31st stays the 31st after a short month.
  def self.next_monthly(months, start, time, from = Time.zone.now)
    hour, min = hour_min(time)
    zone  = self.zone
    now   = from.in_time_zone(zone)
    start = (start.is_a?(Date) ? start : Date.parse(start.to_s) rescue nil) || now.to_date
    passed = ((now.year * 12) + now.month) - ((start.year * 12) + start.month)
    k = [(passed / months) - 1, 0].max
    loop do
      day = start >> (k * months)
      at  = zone.local(day.year, day.month, day.day, hour, min)
      return at if at >= now.beginning_of_minute

      k += 1
    end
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

    # repeat_months and repeat_start came later than the other fields: read them only once they exist.
    def focus_repeat_monthly?
      has_attribute?(:repeat_months) && has_attribute?(:repeat_start)
    end

    def focus_repeat_months
      focus_repeat_monthly? ? FocusRepeatTickets.months_of(repeat_months) : nil
    end

    def focus_repeat_changed?
      %i[state_id repeat_days repeat_time repeat_months repeat_start].any? do |field|
        has_attribute?(field) && will_save_change_to_attribute?(field)
      end
    end

    def focus_repeat_schedule
      return if !focus_repeat_fields?

      days   = Array(repeat_days).compact_blank
      months = focus_repeat_months
      if (days.empty? && !months) || state&.state_type&.name != 'closed'
        self.repeat_next_at = nil
      elsif repeat_next_at.nil? || focus_repeat_changed?
        self.repeat_next_at = FocusRepeatTickets.next_run(days, repeat_time, months: months,
                                                                             start: (repeat_start if months))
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
        schedule = { repeat_days: previous.repeat_days, repeat_time: previous.repeat_time }
        cleared  = { repeat_days: [], repeat_time: '', repeat_next_at: nil }
        if focus_repeat_monthly?
          schedule.merge!(repeat_months: previous.repeat_months, repeat_start: previous.repeat_start)
          cleared.merge!(repeat_months: '', repeat_start: nil)
        end
        update!(schedule)
        previous.update!(cleared)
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
