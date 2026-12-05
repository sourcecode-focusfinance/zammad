// Repeat schedule text, shared by the Repeat row (RepeatPicker) and the cards' label.
// Days are keys 'mon' … 'sun'; time is "HH:mm" (ticket fields repeat_days, repeat_time).
import { fmtDate, t } from './i18n.js'

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
export const WEEKDAYS = DAYS.slice(0, 5)
export const DEFAULT_TIME = '09:00'

// 2024-01-01 was a Monday: day names in the user's language.
const dayDate = (key) => new Date(2024, 0, 1 + DAYS.indexOf(key), 12)
export const dayName = (key, weekday = 'long') => fmtDate(dayDate(key), { weekday })
export const sorted = (list) => DAYS.filter((d) => list.includes(d))
export const same = (a, b) => a.length === b.length && a.every((d) => b.includes(d))

export const timeText = (value) => {
  const [h, m] = (value || DEFAULT_TIME).split(':').map(Number)
  return fmtDate(new Date(2024, 0, 1, h, m), { hour: '2-digit', minute: '2-digit' })
}
export function daysText(list) {
  if (same(list, DAYS)) return t('Every day')
  if (same(list, WEEKDAYS)) return t('Weekdays')
  if (list.length === 1) return t('Every %s', dayName(list[0]))
  return sorted(list).map((d) => dayName(d, 'short')).join(', ')
}
// "Weekdays · 09:00", "" when it doesn't repeat.
export const scheduleText = (days, time) => (days?.length ? `${daysText(days)} · ${timeText(time)}` : '')
