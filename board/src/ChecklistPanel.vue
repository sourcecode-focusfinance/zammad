<script setup>
// The ticket's checklist: title, progress, items (check, edit, delete, reorder)
// and an "Add item" field. TicketPanel owns the checklist object; this
// component changes it only through the `update` event, which carries an
// updater function (old checklist -> new checklist, or null when deleted), so
// the header chip, the Details row and the tab label all read the same data.
import { computed, nextTick, ref, watch } from 'vue'
import * as api from './api.js'
import { t } from './i18n.js'

const props = defineProps({
  ticketId: { type: Number, required: true },
  checklist: { type: Object, default: null }, // { id, name, items: [{ id, text, checked, ticket_id }], tickets }
  loading: { type: Boolean, default: false },
  loadError: { type: String, default: '' },
})
const emit = defineEmits(['update', 'created', 'deleted', 'error', 'login', 'open', 'retry'])

const update = (fn) => emit('update', fn)
const setItem = (id, changes) =>
  update((c) => c && { ...c, items: c.items.map((i) => (i.id === id ? { ...i, ...changes } : i)) })

function fail(e, what) {
  if (e instanceof api.NotLoggedIn) emit('login')
  else emit('error', `${what}: ${e.message}`)
}

// Merge one item from the server (it may now link to a ticket and so be checked).
function mergeItem(res, replaceId = null) {
  if (!res) return
  update((c) => c && {
    ...c,
    items: c.items.map((i) => (i.id === (replaceId ?? res.item.id) ? res.item : i)),
    tickets: { ...c.tickets, ...res.tickets },
  })
}

const items = computed(() => props.checklist?.items || [])
const done = computed(() => items.value.filter((i) => i.checked).length)
const pct = computed(() => (items.value.length ? Math.round((done.value / items.value.length) * 100) : 0))

const pending = ref(new Set()) // item ids with a request in flight
const isPending = (id) => pending.value.has(id)
function setPending(id, on) {
  const s = new Set(pending.value)
  on ? s.add(id) : s.delete(id)
  pending.value = s
}

const linked = (item) => (item.ticket_id ? props.checklist?.tickets?.[item.ticket_id] || null : null)

// ----- create / delete the checklist -----------------------------------------

const creating = ref(false)
const addInput = ref(null)
async function createChecklist() {
  creating.value = true
  try {
    const c = await api.createChecklist(props.ticketId)
    if (!c) throw new Error(t('Zammad did not return the new checklist'))
    update(() => c)
    emit('created', c.id)
    await nextTick()
    addInput.value?.focus()
  } catch (e) {
    fail(e, t('Checklist not added'))
  } finally {
    creating.value = false
  }
}

const confirmDelete = ref(false)
const deleting = ref(false)
async function deleteChecklist() {
  deleting.value = true
  try {
    await api.deleteChecklist(props.checklist.id)
    confirmDelete.value = false
    update(() => null)
    emit('deleted')
  } catch (e) {
    fail(e, t('Checklist not deleted'))
  } finally {
    deleting.value = false
  }
}

// ----- title -----------------------------------------------------------------

const title = ref('')
watch(() => props.checklist?.name, (n) => (title.value = n || ''), { immediate: true })
async function saveTitle() {
  const name = title.value.trim()
  const before = props.checklist?.name || ''
  if (!props.checklist || name === before) { title.value = before; return }
  update((c) => c && { ...c, name })
  try {
    await api.updateChecklist(props.checklist.id, { name })
  } catch (e) {
    update((c) => c && { ...c, name: before })
    fail(e, t('Title not saved'))
  }
}
function onTitleKey(e) {
  if (e.key === 'Enter') { e.preventDefault(); e.target.blur() }
  else if (e.key === 'Escape') {
    e.stopPropagation()
    title.value = props.checklist?.name || ''
    e.target.blur()
  }
}

// ----- items -----------------------------------------------------------------

async function toggle(item) {
  if (item.ticket_id || isPending(item.id)) return
  const to = !item.checked
  setItem(item.id, { checked: to })
  setPending(item.id, true)
  try {
    mergeItem(await api.updateChecklistItem(item.id, { checked: to }))
  } catch (e) {
    setItem(item.id, { checked: !to })
    fail(e, t('Item not updated'))
  } finally {
    setPending(item.id, false)
  }
}

const editingId = ref(null)
const editText = ref('')
const editInput = ref(null)
async function startEdit(item) {
  if (item.ticket_id || isPending(item.id)) return
  editingId.value = item.id
  editText.value = item.text
  await nextTick()
  const el = Array.isArray(editInput.value) ? editInput.value[0] : editInput.value
  el?.focus()
}
function cancelEdit() {
  editingId.value = null
}
async function saveEdit(item) {
  if (editingId.value !== item.id) return // already saved or cancelled
  const text = editText.value.trim()
  editingId.value = null
  if (!text || text === item.text) return
  const before = item.text
  setItem(item.id, { text })
  setPending(item.id, true)
  try {
    mergeItem(await api.updateChecklistItem(item.id, { text }))
  } catch (e) {
    setItem(item.id, { text: before })
    fail(e, t('Item not saved'))
  } finally {
    setPending(item.id, false)
  }
}
function onEditKey(e, item) {
  if (e.key === 'Enter') { e.preventDefault(); saveEdit(item) }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelEdit() }
}

async function removeItem(item) {
  if (isPending(item.id)) return
  const at = items.value.findIndex((i) => i.id === item.id)
  update((c) => c && { ...c, items: c.items.filter((i) => i.id !== item.id) })
  try {
    await api.deleteChecklistItem(item.id)
  } catch (e) {
    update((c) => {
      if (!c || c.items.some((i) => i.id === item.id)) return c
      const list = [...c.items]
      list.splice(Math.min(at, list.length), 0, item)
      return { ...c, items: list }
    })
    fail(e, t('Item not deleted'))
  }
}

const newText = ref('')
let tempId = 0
async function addItem() {
  const text = newText.value.trim()
  if (!text || !props.checklist) return
  newText.value = ''
  const tmp = `new-${++tempId}`
  update((c) => c && { ...c, items: [...c.items, { id: tmp, text, checked: false, ticket_id: null }] })
  setPending(tmp, true)
  try {
    const res = await api.addChecklistItem(props.checklist.id, text)
    if (!res) throw new Error(t('Zammad did not return the new item'))
    mergeItem(res, tmp)
  } catch (e) {
    update((c) => c && { ...c, items: c.items.filter((i) => i.id !== tmp) })
    if (!newText.value) newText.value = text
    fail(e, t('Item not added'))
  } finally {
    setPending(tmp, false)
  }
}
function onAddKey(e) {
  if (e.key === 'Enter') { e.preventDefault(); addItem() }
  else if (e.key === 'Escape' && newText.value) { e.stopPropagation(); newText.value = '' }
}

function openLinked(e, ticketId) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return // new tab / window
  e.preventDefault()
  emit('open', ticketId)
}

// ----- reorder (Zammad keeps the order in checklist.sorted_item_ids) ---------

const canReorder = computed(() => items.value.length > 1 && !items.value.some((i) => typeof i.id !== 'number'))
async function saveOrder(next) {
  const before = props.checklist.items
  update((c) => c && { ...c, items: next })
  try {
    await api.updateChecklist(props.checklist.id, { sorted_item_ids: next.map((i) => String(i.id)) })
  } catch (e) {
    update((c) => c && { ...c, items: before })
    fail(e, t('Order not saved'))
  }
}
function moveTo(id, index) {
  const list = [...items.value]
  const from = list.findIndex((i) => i.id === id)
  if (from === -1 || index < 0 || index >= list.length || from === index) return false
  const [it] = list.splice(from, 1)
  list.splice(index, 0, it)
  saveOrder(list)
  return true
}

const dragId = ref(null)
const dropAt = ref(null) // index the dragged item will land on
function onDragStart(e, item) {
  dragId.value = item.id
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', String(item.id))
  const row = e.target.closest('.cl-item')
  if (row) e.dataTransfer.setDragImage(row, 16, 16)
}
function onDragOver(e, index) {
  if (dragId.value === null) return
  e.preventDefault()
  const r = e.currentTarget.getBoundingClientRect()
  const after = e.clientY > r.top + r.height / 2
  const from = items.value.findIndex((i) => i.id === dragId.value)
  let to = index + (after ? 1 : 0)
  if (to > from) to -= 1
  dropAt.value = to
}
function onDrop(e) {
  e.preventDefault()
  if (dragId.value !== null && dropAt.value !== null) moveTo(dragId.value, dropAt.value)
  onDragEnd()
}
function onDragEnd() {
  dragId.value = null
  dropAt.value = null
}
// Keyboard: arrow up / down on the handle moves the item.
async function onHandleKey(e, index) {
  const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
  if (!by) return
  e.preventDefault()
  const id = items.value[index].id
  if (!moveTo(id, index + by)) return
  await nextTick()
  e.currentTarget?.closest('.cl-items')?.querySelectorAll('.cl-handle')[index + by]?.focus()
}
const dropLine = (index) => {
  if (dragId.value === null || dropAt.value === null) return ''
  const from = items.value.findIndex((i) => i.id === dragId.value)
  if (dropAt.value === from) return ''
  if (index === dropAt.value) return dropAt.value > from ? 'is-drop-after' : 'is-drop-before'
  return ''
}
</script>

<template>
  <div class="cl">
    <p v-if="loading && !checklist" class="cl-empty">{{ t('Loading checklist') }}</p>

    <div v-else-if="loadError && !checklist" class="cl-empty">
      <p>{{ loadError }}</p>
      <button type="button" class="cl-btn" @click="emit('retry')">{{ t('Try again') }}</button>
    </div>

    <div v-else-if="!checklist" class="cl-empty">
      <p>{{ t('No checklist yet. Break the work into steps and tick them off as you go.') }}</p>
      <button type="button" class="cl-btn is-primary" :disabled="creating" @click="createChecklist">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        {{ creating ? t('Adding checklist') : t('Add checklist') }}
      </button>
    </div>

    <template v-else>
      <input
        v-model="title"
        class="cl-title"
        type="text"
        maxlength="250"
        :placeholder="t('Checklist')"
        :aria-label="t('Checklist title')"
        @keydown="onTitleKey"
        @blur="saveTitle"
      />

      <div class="cl-progress">
        <span
          class="cl-bar"
          role="progressbar"
          :aria-label="t('Checklist progress')"
          :aria-valuenow="done"
          aria-valuemin="0"
          :aria-valuemax="items.length"
        ><span class="cl-bar-fill" :style="{ width: `${pct}%` }"></span></span>
        <span class="cl-count">{{ t('%s of %s done', done, items.length) }}</span>
      </div>

      <ul v-if="items.length" class="cl-items" @dragleave.self="dropAt = null">
        <li
          v-for="(item, index) in items"
          :key="item.id"
          class="cl-item"
          :class="[{ 'is-checked': item.checked, 'is-pending': isPending(item.id), 'is-dragging': dragId === item.id }, dropLine(index)]"
          @dragover="onDragOver($event, index)"
          @drop="onDrop"
        >
          <!-- a span, not a button: Firefox won't start a drag from a <button> -->
          <span
            v-if="canReorder"
            role="button"
            tabindex="0"
            class="cl-handle"
            draggable="true"
            :aria-label="t('Move “%s”. Use the arrow keys to move it up or down', item.text || t('item'))"
            :title="t('Drag to reorder')"
            @dragstart="onDragStart($event, item)"
            @dragend="onDragEnd"
            @keydown="onHandleKey($event, index)"
          >
            <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><g fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></g></svg>
          </span>

          <label class="cl-check" :title="item.ticket_id ? t('Ticks itself when the linked ticket is closed') : undefined">
            <input
              type="checkbox"
              :checked="item.checked"
              :disabled="!!item.ticket_id || isPending(item.id)"
              :aria-label="item.ticket_id ? (item.checked ? t('Linked ticket, closed') : t('Linked ticket, not closed')) : t('Done: %s', item.text || t('item'))"
              @change="toggle(item)"
            />
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 8.5l2.5 2.5L12 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </label>

          <input
            v-if="editingId === item.id"
            ref="editInput"
            v-model="editText"
            class="cl-edit"
            type="text"
            :aria-label="t('Item text')"
            @keydown="onEditKey($event, item)"
            @blur="saveEdit(item)"
          />
          <a
            v-else-if="linked(item)"
            class="cl-text is-link"
            :href="api.boardTicketUrl(item.ticket_id)"
            :title="t('Open ticket #%s', linked(item).number)"
            @click="openLinked($event, item.ticket_id)"
          ><span class="cl-num">#{{ linked(item).number }}</span> {{ linked(item).title }}</a>
          <span v-else-if="item.ticket_id" class="cl-text is-muted" :title="t(`You don't have access to the linked ticket`)">
            {{ item.text || t('Linked ticket') }} <span class="cl-note">{{ t('(no access)') }}</span>
          </span>
          <button
            v-else
            type="button"
            class="cl-text"
            :class="{ 'is-empty': !item.text }"
            :disabled="isPending(item.id)"
            :title="t('Click to edit')"
            @click="startEdit(item)"
          >{{ item.text || t('Untitled item') }}</button>

          <button
            type="button"
            class="cl-x"
            :aria-label="t('Delete item %s', item.text || '').trim()"
            :title="t('Delete item')"
            :disabled="isPending(item.id)"
            @click="removeItem(item)"
          >
            <svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>
          </button>
        </li>
      </ul>

      <div class="cl-add">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        <input
          ref="addInput"
          v-model="newText"
          type="text"
          :placeholder="t('Add item')"
          :aria-label="t('Add item')"
          :title="t('Type a ticket number like Ticket#31001 to link that ticket')"
          @keydown="onAddKey"
        />
      </div>

      <div class="cl-foot">
        <button v-if="!confirmDelete" type="button" class="tp-quiet" @click="confirmDelete = true">
          <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          {{ t('Delete checklist') }}
        </button>
        <div v-else class="cl-confirm" role="group" :aria-label="t('Confirm delete')">
          <span>{{ !items.length ? t('Delete this checklist?') : items.length === 1 ? t('Delete this checklist and its 1 item?') : t('Delete this checklist and its %s items?', items.length) }}</span>
          <button type="button" class="cl-btn is-danger" :disabled="deleting" @click="deleteChecklist">{{ deleting ? t('Deleting') : t('Delete') }}</button>
          <button type="button" class="cl-btn" :disabled="deleting" @click="confirmDelete = false">{{ t('Cancel') }}</button>
        </div>
      </div>
    </template>
  </div>
</template>
