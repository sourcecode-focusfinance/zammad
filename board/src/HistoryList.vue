<script setup>
// Ticket history from /api/v1/ticket_history/:id, newest first, without
// Zammad's internal bookkeeping fields.
import { computed } from 'vue'
import { fmtDate, t, tName } from './i18n.js'

const props = defineProps({
  entries: { type: Array, default: () => [] },
  users: { type: Object, default: () => ({}) },
  loading: { type: Boolean, default: false },
})

const HIDDEN = new Set([
  'last_contact_at', 'last_contact_agent_at', 'last_contact_customer_at', 'last_owner_update_at',
  'first_response_at', 'first_response_escalation_at', 'first_response_in_min', 'first_response_diff_in_min',
  'close_at', 'close_escalation_at', 'close_in_min', 'close_diff_in_min',
  'update_escalation_at', 'update_in_min', 'update_diff_in_min', 'escalation_at', 'last_close_at',
  'article_count', 'time_unit',
])
const FIELD = {
  state: 'State', priority: 'Priority', group: 'Group', owner: 'Owner', customer: 'Customer',
  organization: 'Organization', title: 'Title', pending_time: 'Reminder', tag: 'Tag',
}

function who(id) {
  const u = props.users[id] || props.users[String(id)]
  if (!u) return t('Someone')
  return [u.firstname, u.lastname].filter((x) => x && x !== '-').join(' ') || u.email || t('System')
}
const val = (v, attr) => {
  if (v === null || v === undefined || v === '' || v === '-') return attr === 'owner' ? t('no owner') : t('empty')
  if (attr === 'pending_time') {
    const d = new Date(String(v).replace(' UTC', 'Z').replace(' ', 'T'))
    return isNaN(d) ? v : fmt(d)
  }
  // States and priorities come as Zammad names ("open", "2 normal"): show them in the agent's language.
  return attr === 'state' || attr === 'priority' ? tName(v) : v
}

function describe(h) {
  const attr = h.attribute
  const field = t(FIELD[attr] || (attr || '').replace(/_/g, ' '))
  if (h.object === 'Ticket::Article' && h.type === 'created') return t('added a message')
  if (h.object === 'Ticket' && h.type === 'created') return t('created the ticket')
  if (attr === 'tag' && h.type === 'added') return t('added tag “%s”', h.value_to)
  if (attr === 'tag' && h.type === 'removed') return t('removed tag “%s”', h.value_to || h.value_from)
  if (h.type === 'merged_into') return t('merged this ticket into #%s', h.value_to)
  if (h.type === 'received_merge') return t('merged #%s into this ticket', h.value_from)
  if (h.type === 'email') return t('sent an email to %s', h.value_to)
  if (h.type === 'notification') return t('sent a notification to %s', h.value_to)
  if (h.type === 'updated' && attr) return { field, from: val(h.value_from, attr), to: val(h.value_to, attr) }
  return `${t(h.type)}${attr ? ` ${field}` : ''}`
}

const items = computed(() =>
  props.entries
    .filter((h) => !HIDDEN.has(h.attribute))
    .slice()
    .reverse()
    .map((h, i) => ({ key: `${h.created_at}-${i}`, who: who(h.created_by_id), at: h.created_at, what: describe(h) })),
)

function fmt(value) {
  return fmtDate(value, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}
</script>

<template>
  <p v-if="loading && !entries.length" class="hl-empty">{{ t('Loading history') }}</p>
  <p v-else-if="!items.length" class="hl-empty">{{ t('No changes yet') }}</p>
  <ol v-else class="hl">
    <li v-for="it in items" :key="it.key" class="hl-item">
      <p class="hl-line">
        <strong>{{ it.who }}</strong>
        <template v-if="typeof it.what === 'string'"> {{ it.what }}</template>
        <template v-else>
          {{ t('changed %s from', it.what.field) }} <span class="hl-val">{{ it.what.from }}</span>
          {{ t('to') }} <span class="hl-val">{{ it.what.to }}</span>
        </template>
      </p>
      <time class="hl-time" :datetime="it.at">{{ fmt(it.at) }}</time>
    </li>
  </ol>
</template>
