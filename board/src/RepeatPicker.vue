<script setup>
// The "Repeat" row: its button opens a modal to choose on which weekdays, at what
// time, the ticket repeats. Once a repeating ticket is Done, Zammad creates the next
// one at the first of those times (migration/scripts/006,
// migration/initializers/repeat_tickets.rb).
// Answers `change` with { repeat_days: ['mon', …], repeat_time: '09:00' }; no days = off.
import { computed, nextTick, ref } from 'vue'
import { fmtDate, t } from './i18n.js'
import { DAYS, DEFAULT_TIME, WEEKDAYS, dayName, daysText, same, scheduleText, sorted, timeText } from './repeat.js'

const props = defineProps({
  days: { type: Array, default: () => [] }, // ['mon', 'wed']
  time: { type: String, default: '' }, // '09:00'
  nextAt: { type: String, default: '' }, // ISO, when the next ticket is due (Done tickets)
  from: { type: String, default: '' }, // number of the ticket this one repeats
  number: { type: String, default: '' }, // this ticket's number, for the heading
  disabled: { type: Boolean, default: false },
  labelledby: { type: String, default: '' },
})
const emit = defineEmits(['change'])

const on = computed(() => props.days.length > 0)
const summary = computed(() => scheduleText(props.days, props.time))
const nextText = (iso) => fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

// ----- modal -------------------------------------------------------------------
const open = ref(false)
const opener = ref(null)
const modal = ref(null)
const pickDays = ref([])
const pickTime = ref(DEFAULT_TIME)

async function show() {
  pickDays.value = sorted(props.days)
  pickTime.value = props.time || DEFAULT_TIME
  open.value = true
  await nextTick()
  modal.value?.querySelector('.rp-day')?.focus()
}
function close() {
  open.value = false
  nextTick(() => opener.value?.focus())
}
const toggleDay = (d) =>
  (pickDays.value = pickDays.value.includes(d) ? pickDays.value.filter((x) => x !== d) : sorted([...pickDays.value, d]))
const preview = computed(() =>
  pickDays.value.length ? t('%s at %s', daysText(pickDays.value), timeText(pickTime.value)) : t("Doesn't repeat"),
)
const unchanged = computed(() => same(pickDays.value, props.days) && (!on.value || pickTime.value === (props.time || DEFAULT_TIME)))

function save(days = pickDays.value) {
  emit('change', { repeat_days: sorted(days), repeat_time: days.length ? pickTime.value || DEFAULT_TIME : '' })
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
          <fieldset class="rp-field">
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

          <label class="rp-field rp-time">
            <span class="rp-legend">{{ t('At') }}</span>
            <input v-model="pickTime" class="tp-datetime" type="time" required />
          </label>

          <div class="rp-summary" aria-live="polite">
            <strong>{{ preview }}</strong>
            <span v-if="pickDays.length">{{ t('Once this ticket is done, the next one is created at the first of these times, with the same text, checklist and tags.') }}</span>
            <span v-if="on && nextAt && unchanged">{{ t('Next ticket %s', nextText(nextAt)) }}</span>
            <span v-if="from">{{ t('Repeats ticket #%s', from) }}</span>
          </div>
        </div>

        <footer class="lm-foot">
          <button v-if="on" type="button" class="tp-quiet is-danger rp-off" @click="save([])">{{ t("Don't repeat") }}</button>
          <span v-else class="lm-keys">{{ t('Esc to close') }}</span>
          <div class="lm-foot-btns">
            <button type="button" class="bd-btn" @click="close">{{ t('Cancel') }}</button>
            <button type="button" class="bd-btn is-primary" :disabled="unchanged || (!pickDays.length && !on)" @click="save()">{{ t('Save') }}</button>
          </div>
        </footer>
      </section>
    </div>
  </Teleport>
</template>
