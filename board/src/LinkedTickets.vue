<script setup>
// The ticket's linked tickets, grouped (parent / child / related). "Link a
// ticket" is an icon in TicketPanel's top bar. Shown twice in TicketPanel: in Details and in the
// Linked tab. Drag (or ↑ ↓ on the grip) reorders within a group; TicketPanel
// owns the links and saves the order through `move`.
import { nextTick, ref, watch } from 'vue'
import * as api from './api.js'
import { t, tName } from './i18n.js'
import { agentName } from './richText.js'
import { toneOf } from './states.js'
import MapIcon from './MapIcon.vue'

const props = defineProps({
  groups: { type: Array, required: true }, // [{ type, items: [ticket] }]
  states: { type: Array, default: () => [] },
  agents: { type: Array, default: () => [] }, // to name each ticket's owner
  canEdit: { type: Boolean, default: false },
  mode: { type: String, default: 'drawer' },
  unlinking: { type: Number, default: null }, // id of the ticket being unlinked
  move: { type: Function, required: true }, // (type, id, index) -> moved?
  emptyHint: { type: Boolean, default: false }, // say so when there are none
  flashIds: { type: Array, default: () => [] }, // just-linked tickets: blink once (a new array each time)
  ticketId: { type: Number, default: null }, // for the relation map link
})
const emit = defineEmits(['open', 'unlink', 'map'])

const label = (type, n) =>
  type === 'parent' ? (n > 1 ? t('Parent tickets') : t('Parent ticket'))
    : type === 'child' ? (n > 1 ? t('Child tickets') : t('Child ticket'))
      : t('Linked tickets')
const stateOf = (lt) => props.states.find((s) => s.id === lt.state_id)
// The assigned agent's name; '' when nobody is (owner 1 = Zammad's "nobody").
const ownerOf = (lt) => {
  const u = lt.owner_id && lt.owner_id !== 1 ? props.agents.find((a) => a.id === lt.owner_id) : null
  return u ? agentName(u) : ''
}

// A moved or just-linked row blinks once so the eye can find it.
const flashing = ref(new Set())
let flashTimer
function flash(...ids) {
  clearTimeout(flashTimer)
  flashing.value = new Set()
  nextTick(() => {
    flashing.value = new Set(ids)
    flashTimer = setTimeout(() => (flashing.value = new Set()), 900)
  })
}
watch(() => props.flashIds, (ids) => ids.length && flash(...ids))
function moveAndFlash(type, id, index) {
  const moved = props.move(type, id, index)
  if (moved) flash(id)
  return moved
}

const drag = ref(null) // { type, id }
const dropAt = ref(null) // index the dragged ticket will land on
function onDragStart(e, type, lt) {
  drag.value = { type, id: lt.id }
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', String(lt.id))
  const row = e.target.closest('.tp-link-row')
  if (row) e.dataTransfer.setDragImage(row, 16, 16)
}
function onDragOver(e, g, index) {
  if (!drag.value || drag.value.type !== g.type) return
  e.preventDefault()
  const r = e.currentTarget.getBoundingClientRect()
  const from = g.items.findIndex((x) => x.id === drag.value.id)
  let to = index + (e.clientY > r.top + r.height / 2 ? 1 : 0)
  if (to > from) to -= 1
  dropAt.value = to
}
function onDrop(e) {
  e.preventDefault()
  if (drag.value && dropAt.value !== null) moveAndFlash(drag.value.type, drag.value.id, dropAt.value)
  onDragEnd()
}
function onDragEnd() {
  drag.value = null
  dropAt.value = null
}
async function onHandleKey(e, g, index) {
  const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
  if (!by) return
  e.preventDefault()
  const list = e.currentTarget.closest('.tp-link-list')
  if (!moveAndFlash(g.type, g.items[index].id, index + by)) return
  await nextTick()
  list?.querySelectorAll('.tp-link-handle')[index + by]?.focus()
}
const dropLine = (g, index) => {
  if (!drag.value || drag.value.type !== g.type || dropAt.value === null) return ''
  const from = g.items.findIndex((x) => x.id === drag.value.id)
  if (dropAt.value === from || index !== dropAt.value) return ''
  return dropAt.value > from ? 'is-drop-after' : 'is-drop-before'
}
</script>

<template>
  <section v-for="(g, gi) in groups" :key="g.type" class="tp-person tp-links" :aria-label="label(g.type, g.items.length)">
    <p class="tp-person-label tp-links-label">
      {{ label(g.type, g.items.length) }}
      <a
        v-if="gi === 0 && ticketId"
        class="tp-map-link"
        :href="api.boardMapUrl(ticketId)"
        :title="t('Show on the map')"
        :aria-label="t('Show on the map')"
        @click.exact.prevent="emit('map')"
      ><MapIcon :size="15" /></a>
    </p>
    <ul class="tp-link-list" @dragleave.self="dropAt = null">
      <li
        v-for="(lt, index) in g.items"
        :key="lt.id"
        class="tp-link-row"
        :class="[{ 'is-dragging': drag?.id === lt.id, 'is-flash': flashing.has(lt.id) }, dropLine(g, index)]"
        @dragover="onDragOver($event, g, index)"
        @drop="onDrop"
      >
        <!-- a span, not a button: Firefox won't start a drag from a <button> -->
        <span
          v-if="canEdit && g.items.length > 1"
          role="button"
          tabindex="0"
          class="tp-link-handle"
          draggable="true"
          :aria-label="t('Move #%s. Use the arrow keys to move it up or down', lt.number)"
          :title="t('Drag to reorder')"
          @dragstart="onDragStart($event, g.type, lt)"
          @dragend="onDragEnd"
          @keydown="onHandleKey($event, g, index)"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><g fill="currentColor"><circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="6" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="18" r="1.8"/><circle cx="15" cy="18" r="1.8"/></g></svg>
        </span>
        <a
          class="tp-link"
          :href="api.boardTicketUrl(lt.id, mode === 'page')"
          @click.exact.prevent="emit('open', lt.id)"
        ><span class="tp-link-body"><span class="tp-link-title">{{ lt.title }}</span><span v-if="stateOf(lt) || ownerOf(lt)" class="tp-link-meta"><span v-if="stateOf(lt)" class="tp-link-state" :class="`is-${toneOf(stateOf(lt))}`"><span class="tp-dot"></span>{{ tName(stateOf(lt).name) }}</span><span v-if="ownerOf(lt)" class="tp-link-owner" :title="t('Owner')">{{ ownerOf(lt) }}</span></span></span></a>
        <button
          v-if="canEdit"
          type="button"
          class="tp-link-x"
          :disabled="unlinking === lt.id"
          :title="t('Remove link to #%s', lt.number)"
          :aria-label="t('Remove link to #%s', lt.number)"
          @click="emit('unlink', g.type, lt)"
        >
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>
      </li>
    </ul>
  </section>

  <p v-if="emptyHint && !groups.length" class="tp-link-empty">
    {{ t('No linked tickets') }}
    <a v-if="ticketId" class="tp-map-link is-text" :href="api.boardMapUrl(ticketId)" @click.exact.prevent="emit('map')"><MapIcon :size="14" />{{ t('Show on the map') }}</a>
  </p>
</template>
