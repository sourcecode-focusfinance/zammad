<script setup>
// New ticket: title, description (with @mentions), group, owner, state,
// priority and a checklist. The current agent is the customer (no email or
// phone here). Drafts:
// - local: the form autosaves to localStorage (per agent) and comes back when
//   the form reopens, so closing it never loses work;
// - shared: Zammad's "shared drafts" for new tickets (per group, visible to every
//   agent who can create tickets in that group), via "Save draft" and "Drafts".
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as api from './api.js'
import OwnerPicker from './OwnerPicker.vue'
import RepeatPicker from './RepeatPicker.vue'
import { isRepeating } from './repeat.js'
import SearchSelect from './SearchSelect.vue'
import { groupParts } from './format.js'
import { RichText, agentName, textToHtml, toBody } from './richText.js'
import { fmtDate, fmtTime, t, tName } from './i18n.js'
import { isNew, isPending, toneOf } from './states.js'

const props = defineProps({
  me: { type: Object, required: true }, // current user (id, group_ids)
  groups: { type: Array, default: () => [] }, // [{ id, name, active, shared_drafts }]
  states: { type: Array, default: () => [] }, // visible board states
  priorities: { type: Object, default: () => ({}) }, // id -> name
  initialStateId: { type: Number, default: null }, // from a lane's "+"
})
const emit = defineEmits(['close', 'created', 'login'])

const LOCAL_KEY = `board-new-ticket:${props.me.id}`
const LAST_GROUP_KEY = `board-last-group:${props.me.id}`

const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key) || 'null') } catch { return null } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); return true } catch { return false /* storage full or blocked */ } },
  remove(key) { try { localStorage.removeItem(key) } catch { /* blocked */ } },
}

// ----- options ---------------------------------------------------------------

const groupById = computed(() => Object.fromEntries(props.groups.map((g) => [g.id, g])))
const groupList = computed(() =>
  props.groups
    .filter((g) => g.active !== false)
    .map((g) => {
      const p = groupParts(g.name)
      return { id: g.id, label: p.last, parent: p.parent, depth: p.depth, title: p.path, search: p.path, sort: p.path }
    })
    .sort((a, b) => a.sort.localeCompare(b.sort)),
)
const groupLabel = (id) => groupParts(groupById.value[id]?.name || '').path || t('Group %s', id)

const label = tName // state / priority names in the agent's language
const priorityList = computed(() =>
  Object.entries(props.priorities).map(([id, name]) => ({ id: Number(id), name: label(name), raw: name })),
)

const defaultStateId = () =>
  props.initialStateId || props.states.find(isNew)?.id || props.states[0]?.id || null
const defaultPriorityId = () =>
  priorityList.value.find((p) => /normal/i.test(p.raw))?.id || priorityList.value[1]?.id || priorityList.value[0]?.id || null

// Last group used, else the agent's first group with create access, else the first group.
function defaultGroupId() {
  const usable = (id) => groupList.value.some((g) => g.id === Number(id))
  const last = store.get(LAST_GROUP_KEY)
  if (last && usable(last)) return Number(last)
  const own = Object.entries(props.me.group_ids || {})
    .filter(([id, access]) => usable(id) && [].concat(access).some((a) => a === 'full' || a === 'create'))
    .map(([id]) => Number(id))
  const sorted = groupList.value.filter((g) => own.includes(g.id))
  return sorted[0]?.id || groupList.value[0]?.id || null
}

// ----- form ------------------------------------------------------------------

const title = ref('')
const text = ref('') // description, HTML
const groupId = ref(null)
const ownerId = ref(1) // 1 = no owner
const stateId = ref(defaultStateId())
const priorityId = ref(defaultPriorityId())
const items = ref([]) // [{ key, text }]
const newItem = ref('')
let itemKey = 0
const toItems = (texts) => (texts || []).filter((t) => typeof t === 'string').map((t) => ({ key: ++itemKey, text: t }))

const agents = ref([])
const checklistOn = ref(false)
const NO_REPEAT = { repeat_days: [], repeat_months: '', repeat_start: null, repeat_time: '' }
const repeat = ref({ ...NO_REPEAT }) // RepeatPicker
const deadline = ref('') // "2026-12-24", ticket field deadline (migration 007)
const tried = ref(false) // show "required" errors after the first try
const creating = ref(false)
const formError = ref('')
const ownerNote = ref('')

const titleEl = ref(null)
const textEl = ref(null)
const addEl = ref(null)

const currentState = computed(() => props.states.find((s) => s.id === stateId.value))
const stateName = computed(() => currentState.value?.name || '')
const isHigh = computed(() => /high/i.test(props.priorities[priorityId.value] || ''))
const canCreate = computed(() => !!title.value.trim() && !!groupId.value && !creating.value)
const hasContent = computed(() => !!(title.value.trim() || text.value || items.value.some((i) => i.text.trim()) || newItem.value.trim()))

// ----- attachments (sent with the description) -------------------------------
const MAX_FILE_MB = 10
const files = ref([]) // { filename, mimeType, size, data(base64) }
const fileInput = ref(null)
const dropping = ref(false)
function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] || '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}
async function addFiles(list) {
  formError.value = ''
  for (const f of Array.from(list || [])) {
    if (f.size > MAX_FILE_MB * 1048576) { formError.value = t('%s is larger than %s MB', f.name, MAX_FILE_MB); continue }
    files.value.push({ filename: f.name, mimeType: f.type || 'application/octet-stream', size: f.size, data: await readFile(f) })
  }
  if (fileInput.value) fileInput.value.value = ''
}
const removeFile = (i) => files.value.splice(i, 1)
function onDrop(e) {
  dropping.value = false
  if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files)
}
const sizeLabel = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)

// ----- checklist: hidden behind a chip until used ------------------------------
const showChecklist = ref(false)
async function startChecklist() {
  showChecklist.value = true
  await nextTick()
  addEl.value?.focus()
}

// Owner must have full access to the group, or Zammad refuses the ticket.
const fitsGroup = (userId, gid) => {
  const u = agents.value.find((a) => a.id === userId)
  return !!u && (u.group_ids?.[gid] || u.group_ids?.[String(gid)] || []).includes('full')
}
function onGroup(id) {
  groupId.value = id
  ownerNote.value = ''
  if (ownerId.value !== 1 && agents.value.length && !fitsGroup(ownerId.value, id)) {
    ownerNote.value = t("Owner cleared: %s can't own tickets in %s", agentName(agents.value.find((a) => a.id === ownerId.value) || {}) || t('they'), groupLabel(id))
    ownerId.value = 1
  }
}
function onOwner(id) {
  ownerId.value = id
  ownerNote.value = ''
}

// Mentions: agents with any access to the chosen group.
const canSee = (u) => (u.group_ids?.[groupId.value] || u.group_ids?.[String(groupId.value)] || []).length > 0
const mentionable = computed(() => agents.value.filter((u) => u.active !== false && canSee(u)))

// ----- checklist -------------------------------------------------------------

async function addItem() {
  const t = newItem.value.trim()
  if (!t) return
  items.value.push({ key: ++itemKey, text: t })
  newItem.value = ''
  await nextTick()
  addEl.value?.focus()
}
function onAddKey(e) {
  if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); addItem() }
}
async function removeItem(i) {
  items.value.splice(i, 1)
  await nextTick()
  addEl.value?.focus()
}
function onItemKey(e, i) {
  if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); addEl.value?.focus() }
  else if (e.key === 'Backspace' && !items.value[i].text) { e.preventDefault(); removeItem(i) }
}

// Reorder: drag the handle, or arrow up / down on it.
const dragIndex = ref(null)
function move(from, to) {
  if (to < 0 || to >= items.value.length || from === to) return false
  const [it] = items.value.splice(from, 1)
  items.value.splice(to, 0, it)
  return true
}
async function onHandleKey(e, i) {
  const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
  if (!by) return
  e.preventDefault()
  if (!move(i, i + by)) return
  await nextTick()
  e.target.closest('.ct-items')?.querySelectorAll('.cl-handle')[i + by]?.focus()
}
function onDragStart(e, i) {
  dragIndex.value = i
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', String(i))
}
function onDragOver(e, i) {
  if (dragIndex.value === null) return
  e.preventDefault()
  if (move(dragIndex.value, i)) dragIndex.value = i
}

// ----- local draft (always) --------------------------------------------------

const localSavedAt = ref(null)
function snapshot() {
  return {
    title: title.value,
    html: text.value,
    groupId: groupId.value,
    ownerId: ownerId.value,
    stateId: stateId.value,
    priorityId: priorityId.value,
    deadline: deadline.value,
    repeat: repeat.value,
    items: [...items.value.map((i) => i.text), ...(newItem.value.trim() ? [newItem.value.trim()] : [])],
    sharedDraftId: sharedDraftId.value,
    savedAt: new Date().toISOString(),
  }
}
function saveLocal() {
  clearTimeout(saveTimer)
  if (!hasContent.value) {
    store.remove(LOCAL_KEY)
    localSavedAt.value = null
    return
  }
  const snap = snapshot()
  // Images can be too big for the browser's storage: then keep the text at least.
  const saved = store.set(LOCAL_KEY, snap) ||
    store.set(LOCAL_KEY, { ...snap, html: snap.html.replace(/<img[^>]+src="data:[^>]*>/g, '') })
  localSavedAt.value = saved ? new Date(snap.savedAt) : null
}
let saveTimer
let restoring = false
watch([title, text, groupId, ownerId, stateId, priorityId, deadline, repeat, items, newItem], () => {
  if (restoring) return
  clearTimeout(saveTimer)
  saveTimer = setTimeout(saveLocal, 600)
}, { deep: true })

function applyForm(d) {
  restoring = true
  title.value = d.title || ''
  text.value = d.html ?? textToHtml(d.text || '', Array.isArray(d.picked) ? d.picked : [])
  if (d.groupId && groupList.value.some((g) => g.id === Number(d.groupId))) groupId.value = Number(d.groupId)
  ownerId.value = Number(d.ownerId) || 1
  if (d.stateId && props.states.some((s) => s.id === Number(d.stateId))) stateId.value = Number(d.stateId)
  if (d.priorityId && props.priorities[d.priorityId]) priorityId.value = Number(d.priorityId)
  deadline.value = /^\d{4}-\d{2}-\d{2}$/.test(d.deadline || '') ? d.deadline : ''
  const r = d.repeat || {}
  repeat.value = {
    repeat_days: Array.isArray(r.repeat_days) ? r.repeat_days : [],
    repeat_months: typeof r.repeat_months === 'string' ? r.repeat_months : '',
    repeat_start: /^\d{4}-\d{2}-\d{2}$/.test(r.repeat_start || '') ? r.repeat_start : null,
    repeat_time: typeof r.repeat_time === 'string' ? r.repeat_time : '',
  }
  items.value = toItems(d.items)
  newItem.value = ''
  nextTick(() => { restoring = false })
}

// ----- shared drafts ---------------------------------------------------------

const sharedOk = ref(false) // the shared draft API answered
const drafts = ref([]) // all drafts the agent can see
const sharedDraftId = ref(null)
const sharedSavedAt = ref(null)
const sharedBusy = ref(false)
const draftsOpen = ref(false)
const confirmDiscard = ref(false)
const draftsRoot = ref(null)

// Group setting "shared_drafts" (on by default in Zammad).
const sharedOn = computed(() => sharedOk.value && !!groupId.value && groupById.value[groupId.value]?.shared_drafts !== false)
const groupDrafts = computed(() => drafts.value.filter((d) => d.group_id === groupId.value))
const currentDraft = computed(() => drafts.value.find((d) => d.id === sharedDraftId.value) || null)

async function loadDrafts() {
  try {
    drafts.value = await api.sharedDrafts()
    sharedOk.value = true
    if (sharedDraftId.value && !drafts.value.some((d) => d.id === sharedDraftId.value)) sharedDraftId.value = null // deleted elsewhere
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    sharedOk.value = false
  }
}

function draftContent() {
  return {
    title: title.value.trim(),
    body: toBody(text.value),
    owner_id: ownerId.value !== 1 ? ownerId.value : '',
    state_id: stateId.value,
    priority_id: priorityId.value,
    deadline: deadline.value,
    board_repeat: repeat.value,
    board_checklist: [...items.value.map((i) => i.text.trim()).filter(Boolean), ...(newItem.value.trim() ? [newItem.value.trim()] : [])],
  }
}

async function saveShared() {
  if (!sharedOn.value || sharedBusy.value) return
  sharedBusy.value = true
  formError.value = ''
  const data = { name: title.value.trim() || t('Untitled draft'), groupId: groupId.value, content: draftContent() }
  try {
    let res
    try {
      res = sharedDraftId.value ? await api.updateSharedDraft(sharedDraftId.value, data) : await api.createSharedDraft(data)
    } catch (e) {
      if (!sharedDraftId.value || e instanceof api.NotLoggedIn) throw e
      res = await api.createSharedDraft(data) // the old one was deleted meanwhile
    }
    sharedDraftId.value = res.shared_draft_id
    sharedSavedAt.value = new Date()
    saveLocal()
    await loadDrafts()
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else formError.value = t('Draft not saved: %s', e.message)
  } finally {
    sharedBusy.value = false
  }
}

async function openShared(d) {
  draftsOpen.value = false
  sharedBusy.value = true
  formError.value = ''
  try {
    const res = await api.sharedDraft(d.id)
    const c = res.shared_draft_content || {}
    applyForm({
      title: c.title,
      html: c.body || '',
      groupId: d.group_id,
      ownerId: c.owner_id,
      stateId: c.state_id,
      priorityId: c.priority_id,
      deadline: c.deadline,
      repeat: c.board_repeat,
      items: Array.isArray(c.board_checklist) ? c.board_checklist : [],
    })
    sharedDraftId.value = d.id
    sharedSavedAt.value = d.updated_at ? new Date(d.updated_at) : null
    confirmDiscard.value = false
    await nextTick()
    saveLocal()
    titleEl.value?.focus()
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else formError.value = t('Draft not opened: %s', e.message)
  } finally {
    sharedBusy.value = false
  }
}

function resetForm() {
  applyForm({ groupId: groupId.value, stateId: defaultStateId(), priorityId: defaultPriorityId() })
  sharedDraftId.value = null
  sharedSavedAt.value = null
  ownerNote.value = ''
  tried.value = false
  store.remove(LOCAL_KEY)
  localSavedAt.value = null
  nextTick(() => titleEl.value?.focus())
}

async function discard() {
  formError.value = ''
  if (sharedDraftId.value && !confirmDiscard.value) {
    confirmDiscard.value = true
    return
  }
  if (sharedDraftId.value) {
    sharedBusy.value = true
    try {
      await api.deleteSharedDraft(sharedDraftId.value)
    } catch (e) {
      if (e instanceof api.NotLoggedIn) { emit('login'); return }
      // already gone: fine
    } finally {
      sharedBusy.value = false
    }
    loadDrafts()
  }
  confirmDiscard.value = false
  resetForm()
}

function onDraftsOutside(e) {
  if (draftsRoot.value && !draftsRoot.value.contains(e.target)) draftsOpen.value = false
}
watch(draftsOpen, (open) => {
  if (open) document.addEventListener('mousedown', onDraftsOutside)
  else document.removeEventListener('mousedown', onDraftsOutside)
})

const hhmm = fmtTime
const when = (iso) => fmtDate(iso, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const byName = (u) => (u ? [u.firstname, u.lastname].filter((x) => x && x !== '-').join(' ') : '')

// ----- create ----------------------------------------------------------------

async function create() {
  tried.value = true
  formError.value = ''
  if (!title.value.trim()) { titleEl.value?.focus(); return }
  if (!groupId.value || creating.value) return
  if (newItem.value.trim()) addItem()

  const payload = {
    title: title.value.trim(),
    group_id: groupId.value,
    customer_id: props.me.id,
    state_id: stateId.value,
    priority_id: priorityId.value,
  }
  if (ownerId.value && ownerId.value !== 1) payload.owner_id = ownerId.value
  if (isRepeating(repeat.value)) Object.assign(payload, repeat.value)
  if (deadline.value) payload.deadline = deadline.value
  if (isPending(currentState.value)) payload.pending_time = api.defaultPendingTime()
  const body = toBody(text.value)
  if (body || files.value.length) {
    payload.article = {
      // Zammad needs a body when an article is sent; with only files, list their names.
      body: body || `<p>${files.value.map((f) => f.filename.replace(/[&<>"']/g, '')).join(', ')}</p>`,
      content_type: 'text/html',
      type: 'note',
      internal: false,
    }
    if (files.value.length) {
      payload.article.attachments = files.value.map((f) => ({ filename: f.filename, data: f.data, 'mime-type': f.mimeType }))
    }
  }
  // Zammad deletes the shared draft when the ticket uses it, but only if the group still matches.
  const draft = currentDraft.value
  const draftMatches = draft && draft.group_id === groupId.value && sharedOn.value
  if (draftMatches) payload.shared_draft_id = draft.id

  creating.value = true
  try {
    const ticket = await api.createTicket(payload)
    let checklistError = ''
    const texts = items.value.map((i) => i.text.trim()).filter(Boolean)
    if (texts.length && checklistOn.value) {
      try {
        await api.createChecklistItems(ticket.id, texts)
      } catch (e) {
        checklistError = e.message
      }
    }
    if (sharedDraftId.value && !draftMatches) api.deleteSharedDraft(sharedDraftId.value).catch(() => {})
    clearTimeout(saveTimer)
    store.remove(LOCAL_KEY)
    store.set(LAST_GROUP_KEY, groupId.value)
    created = true
    emit('created', { ticket, checklistError })
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else formError.value = t('Ticket not created: %s', e.message)
  } finally {
    creating.value = false
  }
}

// ----- open / close ----------------------------------------------------------

let created = false
const close = () => emit('close') // what was typed is kept: see onBeforeUnmount
function onKeydown(e) {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); create() }
  else if (e.key === 'Escape') {
    if (draftsOpen.value) { draftsOpen.value = false; return }
    if (confirmDiscard.value) { confirmDiscard.value = false; return }
    close()
  }
}

onMounted(async () => {
  groupId.value = defaultGroupId()
  const local = store.get(LOCAL_KEY)
  if (local) {
    applyForm(local)
    sharedDraftId.value = local.sharedDraftId || null
    localSavedAt.value = local.savedAt ? new Date(local.savedAt) : null
    if (props.initialStateId) stateId.value = props.initialStateId
  }
  await nextTick()
  titleEl.value?.focus()
  const [list, clOn] = await Promise.all([api.agents(), api.checklistEnabled().catch(() => true), loadDrafts()])
  agents.value = list
  checklistOn.value = clOn
})
onBeforeUnmount(() => {
  // However the form closes (Esc, Cancel, ×, the dimmed board, sign-out), keep a local draft.
  if (!created) saveLocal()
  clearTimeout(saveTimer)
  document.removeEventListener('mousedown', onDraftsOutside)
})
</script>

<template>
  <section
    class="ct"
    :class="{ 'is-dropping': dropping }"
    role="dialog"
    aria-modal="true"
    aria-labelledby="ct-heading"
    @keydown="onKeydown"
    @dragover.prevent="dropping = true"
    @dragleave.self="dropping = false"
    @drop.prevent="onDrop"
  >
    <div class="ct-body">
      <div class="ct-main">
        <header class="ct-head">
          <h1 id="ct-heading" class="ct-heading">{{ t('New ticket') }}</h1>
        </header>

        <form class="ct-scroll" novalidate @submit.prevent="create">
        <input
          ref="titleEl"
          v-model="title"
          class="ct-title"
          type="text"
          maxlength="200"
          :placeholder="t('Ticket title')"
          :aria-label="t('Title')"
          required
          :aria-invalid="tried && !title.trim()"
          :aria-describedby="tried && !title.trim() ? 'ct-title-err' : undefined"
          @keydown.enter.exact.prevent="textEl?.focus()"
        />
        <p v-if="tried && !title.trim()" id="ct-title-err" class="ct-error">{{ t('Add a title') }}</p>

        <div class="ct-desc">
          <RichText
            ref="textEl"
            v-model="text"
            :label="t('Description')"
            :placeholder="t('Describe the work. Type @ to mention a colleague.')"
            :agents="mentionable"
            :no-match="(q) => (groupId ? t('No agent in %s matches “%s”', groupLabel(groupId), q) : t('Pick a group first'))"
            @files="addFiles"
          />
        </div>

        <ul v-if="files.length" class="ct-files" :aria-label="t('Attachments')">
          <li v-for="(f, i) in files" :key="f.filename + i">
            <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
            <span class="ct-file-name">{{ f.filename }}</span>
            <span class="ct-file-size">{{ sizeLabel(f.size) }}</span>
            <button type="button" class="te-x" :aria-label="t('Remove %s', f.filename)" @click="removeFile(i)">
              <svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>
            </button>
          </li>
        </ul>


          <div class="ct-attach">
            <label class="bd-btn ct-attach-btn">
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
              {{ t('Attach files') }}
              <input ref="fileInput" type="file" multiple hidden @change="addFiles($event.target.files)" />
            </label>
            <span class="ct-attach-hint">{{ t('or drop them anywhere on this form') }}</span>
          </div>

          <p v-if="dropping" class="ct-drop-hint" aria-hidden="true">{{ t('Drop files to attach them') }}</p>
        </form>
      </div>

      <aside class="ct-side" :aria-label="t('Ticket details')">
        <div class="ct-side-top">
          <button class="tp-iconbtn" type="button" :title="t('Close (Esc). What you typed is kept as a draft')" :aria-label="t('Close')" @click="close">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </button>
        </div>

        <div class="ct-side-scroll">
          <dl class="tp-plist ct-plist">
            <div class="tp-prop">
              <dt><label for="ct-state">{{ t('State') }}</label></dt>
              <dd>
                <span class="tp-ghost-wrap has-dot" :class="`is-${toneOf(currentState)}`">
                  <span class="tp-dot" aria-hidden="true"></span>
                  <select id="ct-state" v-model="stateId" class="tp-ghost">
                    <option v-for="st in states" :key="st.id" :value="st.id">{{ label(st.name) }}</option>
                  </select>
                </span>
              </dd>
            </div>
            <p v-if="isPending(currentState)" class="ct-note">{{ t('Reminder set for tomorrow 09:00') }}</p>

            <div class="tp-prop">
              <dt id="ct-repeat-label">{{ t('Repeat') }}</dt>
              <dd>
                <RepeatPicker
                  :days="repeat.repeat_days"
                  :months="repeat.repeat_months"
                  :start="repeat.repeat_start || ''"
                  :time="repeat.repeat_time"
                  labelledby="ct-repeat-label"
                  @change="(r) => (repeat = r)"
                />
              </dd>
            </div>

            <div class="tp-prop">
              <dt><label for="ct-deadline">{{ t('Deadline') }}</label></dt>
              <dd>
                <input id="ct-deadline" v-model="deadline" class="tp-ghost tp-date" :class="{ 'is-empty': !deadline }" type="date" />
              </dd>
            </div>

            <div class="tp-prop">
              <dt><label for="ct-priority">{{ t('Priority') }}</label></dt>
              <dd>
                <span class="tp-ghost-wrap">
                  <select id="ct-priority" v-model="priorityId" class="tp-ghost" :class="{ 'is-high': isHigh }">
                    <option v-for="p in priorityList" :key="p.id" :value="p.id">{{ p.name }}</option>
                  </select>
                </span>
              </dd>
            </div>

            <div class="tp-prop is-top">
              <dt>{{ t('Group') }}</dt>
              <dd>
                <SearchSelect
                  :value="groupId"
                  :options="groupList"
                  :placeholder="t('Pick a group')"
                  :search-label="t('Search groups')"
                  :empty-text="t('No groups match')"
                  @change="onGroup"
                />
                <p v-if="tried && !groupId" class="ct-error">{{ t('Pick a group') }}</p>
              </dd>
            </div>

            <div class="tp-prop is-top">
              <dt>{{ t('Owner') }}</dt>
              <dd>
                <OwnerPicker
                  :owner-id="ownerId"
                  :group-id="groupId || 0"
                  :me-id="me.id"
                  :agents="agents"
                  :disabled="!groupId"
                  @change="onOwner"
                />
                <p v-if="ownerNote" class="ct-note" role="status">{{ ownerNote }}</p>
              </dd>
            </div>
          </dl>

          <div v-if="checklistOn" class="ct-cl" role="group" aria-labelledby="ct-cl-label">
            <h2 id="ct-cl-label" class="ct-label">{{ t('Checklist') }}<span v-if="items.length" class="ct-label-count">{{ items.length }}</span></h2>
            <ul v-if="items.length" class="cl-items ct-items">
              <li
                v-for="(item, i) in items"
                :key="item.key"
                class="cl-item"
                :class="{ 'is-dragging': dragIndex === i }"
                @dragover="onDragOver($event, i)"
                @drop.prevent="dragIndex = null"
              >
                <span
                  v-if="items.length > 1"
                  role="button"
                  tabindex="0"
                  class="cl-handle"
                  draggable="true"
                  :aria-label="t('Move “%s”. Use the arrow keys to move it up or down', item.text || t('item'))"
                  :title="t('Drag to reorder')"
                  @dragstart="onDragStart($event, i)"
                  @dragend="dragIndex = null"
                  @keydown="onHandleKey($event, i)"
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><g fill="currentColor"><circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="6" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="18" r="1.8"/><circle cx="15" cy="18" r="1.8"/></g></svg>
                </span>
                <span class="cl-check" aria-hidden="true">
                  <svg viewBox="0 0 16 16" width="16" height="16"><path d="M4 8.5l2.5 2.5L12 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </span>
                <input
                  v-model="item.text"
                  class="ct-item-input"
                  type="text"
                  maxlength="250"
                  :aria-label="t('Checklist item %s', i + 1)"
                  @keydown="onItemKey($event, i)"
                />
                <button type="button" class="cl-x" :aria-label="t('Remove item %s', item.text).trim()" :title="t('Remove item')" @click="removeItem(i)">
                  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
                </button>
              </li>
            </ul>
            <div class="cl-add">
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
              <input
                ref="addEl"
                v-model="newItem"
                type="text"
                maxlength="250"
                :placeholder="t('Add item')"
                :aria-label="t('Add checklist item')"
                @keydown="onAddKey"
              />
            </div>
          </div>

        </div>
      </aside>
    </div>

    <footer class="ct-foot">
      <div class="ct-draft">
        <template v-if="confirmDiscard">
          <span class="ct-draft-text">{{ t('Delete this shared draft for everyone in %s?', groupLabel(currentDraft?.group_id || groupId)) }}</span>
          <button type="button" class="tp-quiet is-danger" :disabled="sharedBusy" @click="discard">{{ t('Delete draft') }}</button>
          <button type="button" class="tp-quiet" @click="confirmDiscard = false">{{ t('Keep') }}</button>
        </template>
        <template v-else>
          <span v-if="sharedDraftId && sharedSavedAt" class="ct-draft-text" :title="currentDraft ? t('Shared draft “%s” in %s', currentDraft.name, groupLabel(currentDraft.group_id)) : undefined">{{ t('Shared draft saved %s', hhmm(sharedSavedAt)) }}</span>
          <span v-else-if="localSavedAt" class="ct-draft-text" :title="t('Kept in this browser until you create the ticket or discard the draft')">{{ t('Draft saved %s', hhmm(localSavedAt)) }}</span>

          <div v-if="sharedOn || sharedDraftId || localSavedAt" ref="draftsRoot" class="ct-drafts">
            <button type="button" class="tp-iconbtn ct-more" :title="t('Draft options')" :aria-label="t('Draft options')" :aria-expanded="draftsOpen" aria-haspopup="menu" @click="draftsOpen = !draftsOpen">
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><g fill="currentColor"><circle cx="6" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18" cy="12" r="1.7"/></g></svg>
            </button>
            <div v-if="draftsOpen" class="tp-pop ct-drafts-pop" role="menu" :aria-label="t('Draft options')">
              <button
                v-if="sharedOn"
                type="button"
                role="menuitem"
                class="tp-pop-item"
                :disabled="sharedBusy || !hasContent"
                @click="saveShared(); draftsOpen = false"
              >
                <span>{{ sharedDraftId ? t('Update shared draft') : t('Share draft with group') }}</span>
                <span class="tp-pop-hint">{{ groupLabel(groupId) }}</span>
              </button>

              <template v-if="sharedOn && groupDrafts.length">
                <p class="ct-menu-label">{{ t('Shared drafts in %s', groupLabel(groupId)) }}</p>
                <button
                  v-for="d in groupDrafts"
                  :key="d.id"
                  type="button"
                  role="menuitem"
                  class="tp-pop-item ct-draft-item"
                  :class="{ 'is-current': d.id === sharedDraftId }"
                  @click="openShared(d)"
                >
                  <span class="ct-draft-name">{{ d.name }}</span>
                  <span class="tp-pop-hint">{{ byName(d.updated_by) }}<template v-if="byName(d.updated_by)">, </template>{{ when(d.updated_at) }}</span>
                </button>
              </template>

              <button
                v-if="sharedDraftId || localSavedAt"
                type="button"
                role="menuitem"
                class="tp-pop-item is-danger"
                :disabled="sharedBusy"
                @click="draftsOpen = false; discard()"
              >{{ t('Discard draft') }}</button>
            </div>
          </div>
        </template>
      </div>

      <p v-if="formError" class="ct-form-error" role="alert">{{ formError }}</p>

      <div class="ct-actions">
        <button class="bd-btn" type="button" @click="close">{{ t('Cancel') }}</button>
        <button
          class="bd-btn is-primary"
          type="button"
          :disabled="!canCreate"
          :title="!title.trim() ? t('Add a title first') : !groupId ? t('Pick a group first') : t('Create ticket (Ctrl / ⌘ + Enter)')"
          @click="create"
        >{{ creating ? t('Creating ticket') : t('Create ticket') }}</button>
      </div>
    </footer>
  </section>
</template>
