<script setup>
// The "Repeat" row: its button opens a modal to choose how the ticket repeats:
//   Weekly   on some weekdays,
//   Monthly  every 1 … 6 months from a start date (on that day of the month),
//   Yearly   every year on a date,
// at a time. Once a repeating ticket is Done, Zammad creates the next one at the first
// of those times (migration/scripts/006, migration/initializers/repeat_tickets.rb).
// Answers `change` with the ticket fields { repeat_days, repeat_months, repeat_start,
// repeat_time }; all empty = off.
import { computed, nextTick, ref } from 'vue'
import { fmtDate, t } from './i18n.js'
import {
  DAYS, DEFAULT_TIME, MONTHS, WEEKDAYS, dayName, daysText, monthsOf, monthsText, nextDates,
  same, scheduleText, sorted, timeText, todayIso,
} from './repeat.js'

const props = defineProps({
  days: { type: Array, default: () => [] }, // ['mon', 'wed']
  months: { type: [String, Number], default: '' }, // '1' … '6', '12' (yearly)
  start: { type: String, default: '' }, // '2027-01-15', for months
  time: { type: String, default: '' }, // '09:00'
  nextAt: { type: String, default: '' }, // ISO, when the next ticket is due (Done tickets)
  from: { type: String, default: '' }, // number of the ticket this one repeats
  number: { type: String, default: '' }, // this ticket's number, for the heading
  disabled: { type: Boolean, default: false },
  labelledby: { type: String, default: '' },
})
const emit = defineEmits(['change'])

const current = computed(() => ({
  repeat_days: props.days, repeat_months: props.months, repeat_start: props.start, repeat_time: props.time,
}))
const savedMonths = computed(() => monthsOf(props.months))
const on = computed(() => savedMonths.value > 0 || props.days.length > 0)
const summary = computed(() => scheduleText(current.value))
const nextText = (iso) => fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const dateText = (d) => fmtDate(d, { day: 'numeric', month: 'short', year: 'numeric' })

// ----- modal -------------------------------------------------------------------
const open = ref(false)
const opener = ref(null)
const modal = ref(null)
const kind = ref('week') // week | month | year
const pickDays = ref([])
const pickMonths = ref(1) // 1 … 6, for kind 'month'
const pickStart = ref('')
const pickTime = ref(DEFAULT_TIME)

const KINDS = [
  { key: 'week', label: 'Weekly' },
  { key: 'month', label: 'Monthly' },
  { key: 'year', label: 'Yearly' },
]

async function show() {
  const m = savedMonths.value
  kind.value = m === 12 ? 'year' : m ? 'month' : 'week'
  pickDays.value = sorted(props.days)
  pickMonths.value = m && m !== 12 ? m : 1
  pickStart.value = props.start || todayIso()
  pickTime.value = props.time || DEFAULT_TIME
  open.value = true
  await nextTick()
  modal.value?.querySelector('.bd-seg-btn[aria-pressed="true"]')?.focus()
}
function close() {
  open.value = false
  nextTick(() => opener.value?.focus())
}
const toggleDay = (d) =>
  (pickDays.value = pickDays.value.includes(d) ? pickDays.value.filter((x) => x !== d) : sorted([...pickDays.value, d]))

// What Save would store.
const picked = computed(() => {
  const time = pickTime.value || DEFAULT_TIME
  if (kind.value === 'week') {
    return pickDays.value.length
      ? { repeat_days: sorted(pickDays.value), repeat_months: '', repeat_start: null, repeat_time: time }
      : { repeat_days: [], repeat_months: '', repeat_start: null, repeat_time: '' }
  }
  const months = kind.value === 'year' ? 12 : pickMonths.value
  return { repeat_days: [], repeat_months: String(months), repeat_start: pickStart.value || todayIso(), repeat_time: time }
})
const pickedOn = computed(() => picked.value.repeat_days.length > 0 || !!picked.value.repeat_months)
const preview = computed(() => {
  const p = picked.value
  if (!pickedOn.value) return t("Doesn't repeat")
  const what = p.repeat_months ? monthsText(Number(p.repeat_months), p.repeat_start) : daysText(p.repeat_days)
  return t('%s at %s', what, timeText(p.repeat_time))
})
const upcoming = computed(() => (picked.value.repeat_months ? nextDates(Number(picked.value.repeat_months), picked.value.repeat_start) : []))
const unchanged = computed(() => {
  const p = picked.value
  if (!on.value) return !pickedOn.value
  return same(p.repeat_days, props.days) && monthsOf(p.repeat_months) === savedMonths.value &&
    (!savedMonths.value || p.repeat_start === props.start) && p.repeat_time === (props.time || DEFAULT_TIME)
})

function save(off = false) {
  emit('change', off ? { repeat_days: [], repeat_months: '', repeat_start: null, repeat_time: '' } : picked.value)
  close()
}
function onKeydown(e) {
  if (e.key === 'Escape') { e.stopPropagation(); close() }
  else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !unchanged.value) { e.preventDefault(); save() }
}
</script>

<template>
  <button
    ref="opener"
    type="button"
    class="tp-ghost-btn"
    :class="{ 'is-empty': !on }"
    :aria-labelledby="labelledby || undefined"
    aria-haspopup="dialog"
    :disabled="disabled"
    @click="show"
  >{{ on ? summary : t("Doesn't repeat") }}</button>
  <p v-if="on && nextAt" class="rp-next">{{ t('Next ticket %s', nextText(nextAt)) }}</p>

  <Teleport to="body">
    <div v-if="open" class="tp-layer lm-layer" @keydown="onKeydown">
      <div class="tp-scrim" @click="close"></div>
      <section ref="modal" class="lm rp-modal" role="dialog" aria-modal="true" aria-labelledby="rp-heading">
        <header class="lm-head">
          <h2 id="rp-heading" class="lm-heading">{{ number ? t('Repeat #%s', number) : t('Repeat') }}</h2>
          <button type="button" class="tp-iconbtn" :aria-label="t('Close')" @click="close">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </button>
        </header>

        <div class="rp-body">
          <div class="bd-seg is-track bd-seg-full" role="group" :aria-label="t('How often')">
            <button
              v-for="k in KINDS"
              :key="k.key"
              type="button"
              class="bd-seg-btn"
              :aria-pressed="kind === k.key"
              @click="kind = k.key"
            >{{ t(k.label) }}</button>
          </div>

          <!-- Weekly: which days -->
          <fieldset v-if="kind === 'week'" class="rp-field">
            <div class="rp-legend-row">
              <legend class="rp-legend">{{ t('Repeat on') }}</legend>
              <span class="rp-quick">
                <button type="button" class="rp-link" :class="{ 'is-current': same(pickDays, DAYS) }" @click="pickDays = [...DAYS]">{{ t('Every day') }}</button>
                <button type="button" class="rp-link" :class="{ 'is-current': same(pickDays, WEEKDAYS) }" @click="pickDays = [...WEEKDAYS]">{{ t('Weekdays') }}</button>
                <button v-if="pickDays.length" type="button" class="rp-link" @click="pickDays = []">{{ t('Clear') }}</button>
              </span>
            </div>
            <div class="rp-days">
              <button
                v-for="d in DAYS"
                :key="d"
                type="button"
                class="rp-day"
                :class="{ 'is-on': pickDays.includes(d) }"
                :aria-pressed="pickDays.includes(d)"
                :aria-label="dayName(d)"
                @click="toggleDay(d)"
              >{{ dayName(d, 'short') }}</button>
            </div>
          </fieldset>

          <!-- Monthly: every how many months -->
          <fieldset v-else-if="kind === 'month'" class="rp-field">
            <legend class="rp-legend">{{ t('Every') }}</legend>
            <div class="rp-days rp-months">
              <button
                v-for="m in MONTHS"
                :key="m"
                type="button"
                class="rp-day"
                :class="{ 'is-on': pickMonths === m }"
                :aria-pressed="pickMonths === m"
                :aria-label="m === 1 ? t('Every month') : t('Every %s months', m)"
                @click="pickMonths = m"
              >{{ m }}</button>
            </div>
            <span class="rp-unit">{{ pickMonths === 1 ? t('month') : t('months') }}</span>
          </fieldset>

          <div class="rp-row">
            <label v-if="kind !== 'week'" class="rp-field rp-time">
              <span class="rp-legend">{{ kind === 'year' ? t('On') : t('Starting') }}</span>
              <input v-model="pickStart" class="tp-datetime rp-date" type="date" required />
            </label>
            <label class="rp-field rp-time">
              <span class="rp-legend">{{ t('At') }}</span>
              <input v-model="pickTime" class="tp-datetime" type="time" required />
            </label>
          </div>

          <div class="rp-summary" aria-live="polite">
            <strong>{{ preview }}</strong>
            <span v-if="upcoming.length">{{ t('Next dates: %s', upcoming.map(dateText).join(' · ')) }}</span>
            <span v-if="pickedOn">{{ t('Once this ticket is done, the next one is created at the first of these times, with the same text, checklist and tags.') }}</span>
            <span v-if="on && nextAt && unchanged">{{ t('Next ticket %s', nextText(nextAt)) }}</span>
            <span v-if="from">{{ t('Repeats ticket #%s', from) }}</span>
          </div>
        </div>

        <footer class="lm-foot">
          <button v-if="on" type="button" class="tp-quiet is-danger rp-off" @click="save(true)">{{ t("Don't repeat") }}</button>
          <span v-else class="lm-keys">{{ t('Esc to close') }}</span>
          <div class="lm-foot-btns">
            <button type="button" class="bd-btn" @click="close">{{ t('Cancel') }}</button>
            <button type="button" class="bd-btn is-primary" :disabled="unchanged || (!pickedOn && !on)" @click="save()">{{ t('Save') }}</button>
          </div>
        </footer>
      </section>
    </div>
  </Teleport>
</template>
