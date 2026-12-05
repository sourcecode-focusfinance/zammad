<script setup>
import { computed } from 'vue'
import { boardTicketUrl } from './api.js'
import { groupParts } from './format.js'
import { fmtAge, fmtDate, t, tName } from './i18n.js'
import { scheduleText } from './repeat.js'

const props = defineProps({
  ticket: { type: Object, required: true },
  customer: { type: String, default: '' },
  owner: { type: Object, default: null }, // { name, initials } or null when unassigned
  group: { type: String, default: '' },
  priority: { type: String, default: '' },
  priorityColor: { type: String, default: '' }, // Zammad's ui_color: high-priority, medium-priority, low-priority
  locked: { type: Boolean, default: false }, // no edit access: can't be dragged
  saving: { type: Boolean, default: false },
  justMoved: { type: Boolean, default: false },
  selected: { type: Boolean, default: false },
  compact: { type: Boolean, default: false }, // list in the split view
  pending: { type: Boolean, default: false }, // show the reminder time instead of the age
  checklist: { type: Object, default: null }, // { done, total }
  done: { type: Boolean, default: false }, // in a Done lane: a past deadline isn't overdue
})
const emit = defineEmits(['dragstart', 'dragend', 'open'])

// Plain click opens the ticket; Ctrl/⌘ click keeps the browser's "new tab" behaviour.
function onTitleClick(e) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
  e.preventDefault()
  emit('open')
}

const grp = computed(() => groupParts(props.group))
const clDone = computed(() => !!props.checklist && props.checklist.done >= props.checklist.total)
const isHigh = computed(() => /high/i.test(props.priority))

// Labels: "Repeat" (repeat_days, migration 006) and "Due <date>" (deadline, migration 007).
const repeats = computed(() => (props.ticket.repeat_days || []).length > 0)
const labelCount = computed(() => (repeats.value ? 1 : 0) + (due.value ? 1 : 0))
const schedule = computed(() => scheduleText(props.ticket.repeat_days, props.ticket.repeat_time))
const todayKey = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
// deadline is a plain date ("2026-12-24"): read it as local noon, not UTC midnight.
const due = computed(() => {
  const value = props.ticket.deadline
  if (!value) return null
  const day = String(value).slice(0, 10)
  const date = new Date(`${day}T12:00:00`)
  const today = todayKey()
  const tone = props.done ? 'done' : day < today ? 'overdue' : day === today ? 'today' : 'later'
  // Number date: 24/12, with the year when it isn't this year (24/12/27).
  const sameYear = day.slice(0, 4) === today.slice(0, 4)
  const text = fmtDate(date, sameYear ? { day: '2-digit', month: '2-digit' } : { day: '2-digit', month: '2-digit', year: '2-digit' })
  return { text, tone, title: t('Deadline %s', fmtDate(date, { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })) }
})

const updated = computed(() => fmtAge(props.ticket.updated_at))
const reminder = computed(() =>
  props.pending && props.ticket.pending_time
    ? fmtDate(props.ticket.pending_time, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
    : '',
)
</script>

<template>
  <article
    class="bd-card"
    :class="{ [`has-labels-${labelCount}`]: labelCount && !compact, 'is-saving': saving, [`is-${priorityColor}`]: priorityColor && !compact, 'is-moved': justMoved, 'is-selected': selected, 'is-compact': compact }"
    :draggable="!compact && !locked"
    :aria-current="selected ? 'true' : undefined"
    @dragstart="$emit('dragstart', $event)"
    @dragend="$emit('dragend', $event)"
    @click="$emit('open')"
  >
    <a class="bd-title" :href="boardTicketUrl(ticket.id, true)" :title="ticket.title" draggable="false" @click.stop="onTitleClick">
      {{ ticket.title }}
    </a>
    <div v-if="repeats || due" class="bd-labels">
      <span v-if="repeats" class="bd-label is-repeat" :title="t('Repeats: %s', schedule)">
        <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><path d="M17 2l3 3-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 0 1-4 4H4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span class="bd-label-text">{{ schedule }}</span>
      </span>
      <span v-if="due" class="bd-label is-due" :class="`is-${due.tone}`" :title="due.title">
        {{ t('Due: %s', due.text) }}
      </span>
    </div>
    <div class="bd-meta">
      <p v-if="customer && !compact" class="bd-customer">{{ customer }}</p>
      <p v-if="grp.last" class="bd-groupline" :title="`${t('Group')}: ${grp.path}`">
        <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
        <span class="bd-group-name">{{ grp.last }}</span>
        <span v-if="grp.parent" class="bd-group-parent">{{ grp.parent }}</span>
      </p>
    </div>

    <footer class="bd-card-foot">
      <span class="bd-number">#{{ ticket.number }}</span>
      <span v-if="isHigh" class="bd-high">{{ tName('3 high') }}</span>
      <span
        v-if="checklist && checklist.total"
        class="bd-cl"
        :class="{ 'is-done': clDone }"
        :title="t('Checklist: %s of %s done', checklist.done, checklist.total)"
        :aria-label="t('Checklist: %s of %s done', checklist.done, checklist.total)"
      >
        <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="4" fill="none" stroke="currentColor" stroke-width="2"/><path v-if="clDone" d="M8 12.5l3 3 5-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path v-else d="M8 12h8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
        {{ checklist.done }}/{{ checklist.total }}
      </span>
      <time
        class="bd-time"
        :datetime="reminder ? ticket.pending_time : ticket.updated_at"
        :title="reminder ? t('Reminder %s', fmtDate(ticket.pending_time)) : t('Updated %s', fmtDate(ticket.updated_at))"
      >{{ reminder || updated }}</time>
      <span
        class="bd-avatar"
        :class="{ 'is-empty': !owner }"
        :title="owner ? `${t('Owner')}: ${owner.name}` : t('No owner yet')"
        :aria-label="owner ? `${t('Owner')}: ${owner.name}` : t('No owner yet')"
      >{{ owner ? owner.initials : '' }}</span>
    </footer>
  </article>
</template>
