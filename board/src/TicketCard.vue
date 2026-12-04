<script setup>
import { computed } from 'vue'
import { boardTicketUrl } from './api.js'
import { groupParts } from './format.js'
import { fmtAge, fmtDate, t, tName } from './i18n.js'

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
    :class="{ 'is-saving': saving, [`is-${priorityColor}`]: priorityColor && !compact, 'is-moved': justMoved, 'is-selected': selected, 'is-compact': compact }"
    :draggable="!compact && !locked"
    :aria-current="selected ? 'true' : undefined"
    @dragstart="$emit('dragstart', $event)"
    @dragend="$emit('dragend', $event)"
    @click="$emit('open')"
  >
    <a class="bd-title" :href="boardTicketUrl(ticket.id, true)" :title="ticket.title" draggable="false" @click.stop="onTitleClick">
      {{ ticket.title }}
    </a>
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
