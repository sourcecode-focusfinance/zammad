// Repeat schedule text and dates, shared by the Repeat row (RepeatPicker) and the cards' label.
// Ticket fields (migration 006):
//   repeat_days   ['mon' … 'sun']: weekly on those days
//   repeat_months '1' … '6', '12': every N months (12 = every year) from repeat_start,
//                 on that day of the month; wins over repeat_days
//   repeat_start  '2027-01-15'
//   repeat_time   'HH:mm'
import { fmtDate, t } from './i18n.js'

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
export const WEEKDAYS = DAYS.slice(0, 5)
export const MONTHS = [1, 2, 3, 4, 5, 6] // "every N months"; 12 = yearly
export const DEFAULT_TIME = '09:00'

// 2024-01-01 was a Monday: day names in the user's language.
const dayDate = (key) => new Date(2024, 0, 1 + DAYS.indexOf(key), 12)
export const dayName = (key, weekday = 'long') => fmtDate(dayDate(key), { weekday })
export const sorted = (list) => DAYS.filter((d) => list.includes(d))
export const same = (a, b) => a.length === b.length && a.every((d) => b.includes(d))

// 12 or 1 … 6, else 0 (weekly or off).
export const monthsOf = (value) => {
  const n = Number(value)
  return n === 12 || MONTHS.includes(n) ? n : 0
}
export const isRepeating = (r) => !!r && (monthsOf(r.repeat_months) > 0 || (r.repeat_days || []).length > 0)

// '2027-01-15' <-> a local Date at noon (never shifted a day by the time zone).
export const dateOf = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''))
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) : null
}
export const isoOf = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const todayIso = () => isoOf(new Date())

// start + k months, on start's day or the month's last day (31 Jan + 1 → 28/29 Feb).
function addMonths(start, k) {
  const y = start.getFullYear()
  const m = start.getMonth() + k
  const last = new Date(y, m + 1, 0).getDate()
  return new Date(y, m, Math.min(start.getDate(), last), 12)
}
// The next `count` dates from today on, as Zammad counts them (the initializer's next_monthly).
export function nextDates(months, startIso, count = 3) {
  const start = dateOf(startIso)
  if (!start || !monthsOf(months)) return []
  const today = dateOf(todayIso())
  const out = []
  for (let k = 0; out.length < count && k < 1200; k++) {
    const d = addMonths(start, k * months)
    if (d >= today) out.push(d)
  }
  return out
}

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
// "Every 3 months on day 15", "Every year on 15 Jan".
export function monthsText(months, startIso) {
  const start = dateOf(startIso) || dateOf(todayIso())
  if (months === 12) return t('Every year on %s', fmtDate(start, { day: 'numeric', month: 'short' }))
  if (months === 1) return t('Every month on day %s', start.getDate())
  return t('Every %s months on day %s', months, start.getDate())
}
// "Weekdays · 09:00", "Every 3 months on day 15 · 09:00", "" when it doesn't repeat.
export function scheduleText(r) {
  if (!isRepeating(r)) return ''
  const months = monthsOf(r.repeat_months)
  return `${months ? monthsText(months, r.repeat_start) : daysText(r.repeat_days)} · ${timeText(r.repeat_time)}`
}
