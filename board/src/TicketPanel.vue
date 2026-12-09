<script setup>
// Ticket detail: conversation + note (with files) on the left; on the right
// a Details / Checklist / History switch. Details covers state, reminder,
// priority, group, owner, tags, customer, checklist, linked tickets and merge.
// mode "drawer" = pop-up over the board; mode "page" = the ticket page (next to the ticket list).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import DOMPurify from 'dompurify'
import * as api from './api.js'
import OwnerPicker from './OwnerPicker.vue'
import SearchSelect from './SearchSelect.vue'
import { avatarColor, groupParts } from './format.js'
import { RichText, agentName, hasMentions, toBody } from './richText.js'
import TagEditor from './TagEditor.vue'
import HistoryList from './HistoryList.vue'
import ChecklistPanel from './ChecklistPanel.vue'
import MergeBox from './MergeBox.vue'
import LinkBox from './LinkBox.vue'
import LinkedTickets from './LinkedTickets.vue'
import RepeatPicker from './RepeatPicker.vue'
import ExportDialog from './ExportDialog.vue'
import WordIcon from './WordIcon.vue'
import { isRepeating } from './repeat.js'
import { stripQuoteHeadersHtml, stripQuoteHeadersText } from './quoteHeader.js'
import { fmtAge, fmtDate, t, tName } from './i18n.js'
import { isPending as isPendingState, toneOf, typeOf } from './states.js'

const props = defineProps({
  ticketId: { type: Number, required: true },
  mode: { type: String, default: 'drawer' },
  boardUrl: { type: String, default: '' }, // page mode: where ✕ goes
  states: { type: Array, default: () => [] }, // visible board states
  priorities: { type: Object, default: () => ({}) }, // id -> name
  groupNames: { type: Object, default: () => ({}) }, // id -> name
  moveGroupIds: { type: Array, default: () => [] }, // groups the agent can move tickets to
  access: { type: Object, default: () => ({}) }, // group id -> the user's access levels
  meId: { type: Number, default: null },
})
const emit = defineEmits(['close', 'updated', 'merged', 'login', 'open', 'map', 'progress'])

const MAX_FILE_MB = 10

const loading = ref(true)
// Same rules as Zammad, by the ticket's group.
const canEdit = computed(() => api.hasAccess(props.access, ticket.value?.group_id, 'change'))
// Your own ticket (you are its customer): Zammad takes your comments, unless you
// are an agent who can read its group.
const canComment = computed(() =>
  canEdit.value ||
  (ticket.value?.customer_id === props.meId && !api.hasAccess(props.access, ticket.value?.group_id, 'read')))
const canCreate = computed(() => api.hasAccess(props.access, ticket.value?.group_id, 'create'))
const error = ref('')
const ticket = ref(null)
const users = ref({})
const orgs = ref({})
const thread = ref([])
const tagList = ref([])
const savingField = ref('')
const tagBusy = ref(false)
const notice = ref(null)
const panel = ref(null)
const threadEnd = ref(null)
const scroller = ref(null) // the conversation's scroll area

const sideTab = ref('details') // details | linked | history
// While the conversation is empty (not even a description), the checklist and the
// linked tickets fill the main column instead of sitting in Details.
const early = computed(() => thread.value.length === 0)
const uid = useId()
const mainSlot = `tp-main-slot-${uid}`
const sideSlot = `tp-side-slot-${uid}`
const historyEntries = ref([])
const historyUsers = ref({})
const historyLoading = ref(false)
const showMerge = ref(false)

// Agents (users with group access), loaded once per page.
const agents = ref([])
async function loadAgents() {
  agents.value = await api.agents()
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const [full, arts, tg, clOn] = await Promise.all([
      api.ticketFull(props.ticketId),
      api.articles(props.ticketId),
      api.tags(props.ticketId).catch(() => []),
      api.checklistEnabled(),
      loadAgents(),
    ])
    if (!full.ticket) throw new Error(t("Ticket %s wasn't found, or you don't have access to it", props.ticketId))
    ticket.value = full.ticket
    users.value = full.users
    orgs.value = full.organizations
    thread.value = arts
    tagList.value = tg
    checklistOn.value = clOn
    loadChecklist()
    loadLinks()
    scrollToLatest()
    if (sideTab.value === 'history') loadHistory()
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else error.value = e.message
  } finally {
    loading.value = false
  }
}

async function loadHistory() {
  historyLoading.value = true
  try {
    const data = await api.history(props.ticketId)
    historyEntries.value = data.history || []
    historyUsers.value = data.assets?.User || {}
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
  } finally {
    historyLoading.value = false
  }
}
watch(sideTab, (t) => t === 'history' && loadHistory())

// ----- checklist ------------------------------------------------------------
// The single copy of the ticket's checklist. ChecklistPanel changes it through
// `update` (an updater function); the board's card reads `checklistProgress`.
const checklistOn = ref(false) // admin setting "checklist"
const checklist = ref(null)
const checklistLoading = ref(false)
const checklistError = ref('')

async function loadChecklist() {
  checklistError.value = ''
  const id = ticket.value?.checklist_id
  if (!checklistOn.value || !id) {
    checklist.value = null
    return
  }
  checklistLoading.value = true
  try {
    checklist.value = await api.checklist(id)
  } catch (e) {
    checklist.value = null
    if (e instanceof api.NotLoggedIn) emit('login')
    else checklistError.value = t('Checklist not loaded: %s', e.message)
  } finally {
    checklistLoading.value = false
  }
}

const checklistProgress = computed(() => {
  const items = checklist.value?.items
  if (!items) return null
  const done = items.filter((i) => i.checked).length
  return { done, total: items.length, pct: items.length ? Math.round((done / items.length) * 100) : 0 }
})

const onChecklistUpdate = (fn) => (checklist.value = fn(checklist.value))

// Tell the board, so its card shows the same progress straight away.
watch(checklistProgress, (p) =>
  emit('progress', { ticketId: props.ticketId, progress: p ? { done: p.done, total: p.total } : null }),
)
function onChecklistLinked(checklistId) {
  ticket.value = { ...ticket.value, checklist_id: checklistId }
  emit('updated', { id: props.ticketId, checklist_id: checklistId })
}

// ----- linked tickets ---------------------------------------------------------
// Parent first, then children, then plain links. Within a group, agents can
// drag them into any order: Zammad's links have no position, so the board keeps
// it in ticket.preferences.board_link_order (ticket ids). Preferences changes
// don't show in History and send no notification.
const links = ref([])
async function loadLinks() {
  try {
    links.value = await api.ticketLinks(props.ticketId)
  } catch (e) {
    links.value = []
    if (e instanceof api.NotLoggedIn) emit('login')
  }
}
const linkGroups = computed(() => {
  const out = []
  for (const type of ['parent', 'child', 'normal']) {
    const items = sortByLinkOrder(links.value.filter((l) => l.type === type).map((l) => l.ticket))
    if (items.length) out.push({ type, items })
  }
  return out
})
const linkOrder = computed(() => (ticket.value?.preferences?.board_link_order || []).map(Number))
function sortByLinkOrder(items) {
  const pos = (id) => {
    const i = linkOrder.value.indexOf(id)
    return i === -1 ? Infinity : i
  }
  return [...items].sort((a, b) => pos(a.id) - pos(b.id)) // stable: unknown ones keep Zammad's order
}
async function saveLinkOrder(ids) {
  const before = ticket.value.preferences
  ticket.value = { ...ticket.value, preferences: { ...(before || {}), board_link_order: ids } }
  try {
    await api.updateTicket(props.ticketId, { preferences: { board_link_order: ids } })
  } catch (e) {
    ticket.value = { ...ticket.value, preferences: before }
    if (e instanceof api.NotLoggedIn) emit('login')
    else flash(t('Order not saved'), true)
  }
}
// Moves ticket `id` to `index` within its group and saves the order of all groups.
function moveLink(type, id, index) {
  const group = linkGroups.value.find((g) => g.type === type)
  if (!group) return false
  const list = [...group.items]
  const from = list.findIndex((x) => x.id === id)
  if (from === -1 || index < 0 || index >= list.length || from === index) return false
  const [it] = list.splice(from, 1)
  list.splice(index, 0, it)
  const ids = linkGroups.value.flatMap((g) => (g.type === type ? list : g.items).map((x) => x.id))
  saveLinkOrder(ids)
  return true
}
const flashLinkIds = ref([]) // tickets just linked: LinkedTickets blinks them
// Reloads the links, then blinks the ones that weren't there before.
async function reloadLinksAndFlash() {
  const before = new Set(links.value.map((l) => l.ticket.id))
  await loadLinks()
  flashLinkIds.value = links.value.map((l) => l.ticket.id).filter((id) => !before.has(id))
}
const linkedIds = computed(() => links.value.map((l) => l.ticket.id))
const showLink = ref(false)
function onLinked() {
  reloadLinksAndFlash()
  flash(t('Linked'))
}
const unlinking = ref(null) // id of the ticket being unlinked
async function unlink(type, other) {
  unlinking.value = other.id
  try {
    await api.unlinkTicket(type, other.id, props.ticketId)
    links.value = links.value.filter((l) => !(l.type === type && l.ticket.id === other.id))
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else flash(t('Not unlinked: %s', e.message), true)
  } finally {
    unlinking.value = null
  }
}
// ----- comment -> new ticket -----------------------------------------------------
// The new ticket gets the comment as its first (internal) note, the same group
// and customer, and becomes a child of this ticket.
const splitId = ref(null) // article being turned into a ticket
const splitTitle = ref('')
const splitting = ref(false)
const splitInput = ref(null)

function plainText(a) {
  if (a.content_type !== 'text/html') return a.body || ''
  const div = document.createElement('div')
  div.innerHTML = DOMPurify.sanitize((a.body || '').replace(/<(br|\/p|\/div|\/li)[^>]*>/gi, '\n$&'))
  return div.textContent || ''
}
async function startSplit(a) {
  splitId.value = a.id
  const first = plainText(a).split('\n').map((l) => l.trim()).find(Boolean) || ''
  splitTitle.value = first.length > 80 ? `${first.slice(0, 79)}…` : first
  await nextTick()
  splitInput.value?.[0]?.focus() // ref inside v-for: an array
}
const cancelSplit = () => (splitId.value = null)

async function createFromArticle(a) {
  const title = splitTitle.value.trim()
  if (!title || splitting.value) return
  splitting.value = true
  try {
    const created = await api.createTicket({
      title,
      group_id: ticket.value.group_id,
      customer_id: ticket.value.customer_id,
      article: {
        body: a.body || '',
        content_type: a.content_type === 'text/html' ? 'text/html' : 'text/plain',
        type: 'note',
        internal: true,
      },
    })
    splitId.value = null
    emit('updated', created)
    try {
      await api.linkAsParent(ticket.value.number, created.id)
      flash(t('Created #%s as a child of this ticket', created.number))
    } catch (e) {
      flash(t("Created #%s, but it wasn't linked: %s", created.number, e.message), true)
    }
    reloadLinksAndFlash()
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else flash(t('Ticket not created: %s', e.message), true)
  } finally {
    splitting.value = false
  }
}

// ----- checklist item -> new ticket ----------------------------------------------
// The item's text becomes the title of a new ticket (same group and customer),
// which becomes a child of this ticket; the item then leaves the checklist.
const makingTicketId = ref(null)
async function itemToTicket(item) {
  if (makingTicketId.value) return
  makingTicketId.value = item.id
  try {
    const created = await api.createTicket({
      title: item.text.slice(0, 250),
      group_id: ticket.value.group_id,
      customer_id: ticket.value.customer_id,
    })
    emit('updated', created)
    let linked = true
    try {
      await api.linkAsParent(ticket.value.number, created.id)
    } catch (e) {
      linked = false
      flash(t("Created #%s, but it wasn't linked: %s", created.number, e.message), true)
    }
    try {
      await api.deleteChecklistItem(item.id)
      onChecklistUpdate((c) => c && { ...c, items: c.items.filter((i) => i.id !== item.id) })
    } catch (e) {
      flash(t('Created #%s, but the item is still on the checklist: %s', created.number, e.message), true)
      linked = false
    }
    if (linked) flash(t('Created #%s as a child of this ticket', created.number))
    reloadLinksAndFlash()
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else flash(t('Ticket not created: %s', e.message), true)
  } finally {
    makingTicketId.value = null
  }
}

// Open on the latest comment. Images load later and push it down, so follow
// them while the agent hasn't scrolled away from the bottom.
async function scrollToLatest() {
  await nextTick()
  const el = scroller.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  for (const img of el.querySelectorAll('.tp-content img')) {
    if (img.complete) continue
    const before = el.scrollHeight
    img.addEventListener('load', () => {
      if (before - el.scrollTop - el.clientHeight < 40) el.scrollTop = el.scrollHeight
    }, { once: true })
  }
}

onMounted(async () => {
  await load()
  await nextTick()
  panel.value?.focus()
})
watch(() => props.ticketId, load)

// ----- display helpers ------------------------------------------------------

function userName(id) {
  const u = users.value[id] || agents.value.find((a) => a.id === id)
  if (!u) return ''
  return [u.firstname, u.lastname].filter((x) => x && x !== '-').join(' ') || u.email || u.login || ''
}
const customer = computed(() => users.value[ticket.value?.customer_id] || null)
const orgName = computed(() => orgs.value[ticket.value?.organization_id]?.name || '')
const currentState = computed(() => props.states.find((s) => s.id === ticket.value?.state_id))
const stateName = computed(() => currentState.value?.name || '')
// Every group's name, plus the ticket's own group even if it isn't listed.
const groupOptions = computed(() => ({
  ...props.groupNames,
  ...(ticket.value && !props.groupNames[ticket.value.group_id]
    ? { [ticket.value.group_id]: t('Group %s', ticket.value.group_id) }
    : {}),
}))
// Groups to move to, plus the ticket's own. Nested groups: show the group itself, with its parent muted in front.
const groupList = computed(() =>
  Object.entries(groupOptions.value)
    .filter(([id]) => Number(id) === ticket.value?.group_id || props.moveGroupIds.includes(Number(id)))
    .map(([id, name]) => {
      const g = groupParts(name)
      return { id: Number(id), label: g.last, parent: g.parent, depth: g.depth, title: g.path, search: g.path, sort: g.path }
    })
    .sort((a, b) => a.sort.localeCompare(b.sort)),
)
const groupShort = computed(() => groupParts(groupName.value))
const isPending = computed(() => isPendingState(currentState.value))
const reminderState = computed(() => props.states.find((s) => typeOf(s) === 'pending reminder'))

const label = tName // state / priority names in the agent's language
const priorityName = computed(() => (props.priorities[ticket.value?.priority_id] || '').replace(/^\d+\s*/, ''))
const isHigh = computed(() => /high/i.test(priorityName.value))
const isLow = computed(() => /low/i.test(priorityName.value))
const groupName = computed(() => groupOptions.value[ticket.value?.group_id] || '')

// "5 min ago"; the full date shows on hover.
const ago = (iso) => {
  const age = fmtAge(iso)
  return age === t('now') ? t('just now') : t('%s ago', age)
}
const fmt = (iso) => fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const initialsOf = (text) =>
  (text || '?').replace(/<.*>/, '').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase()

const senderName = (a) => (a.from || a.created_by || '').replace(/\s*<.*>$/, '').replace(/^"|"$/g, '')

function bodyHtml(a) {
  if (a.content_type === 'text/html') {
    const root = DOMPurify.sanitize(a.body || '', {
      FORBID_TAGS: ['style', 'form', 'input'], FORBID_ATTR: ['style'], RETURN_DOM: true,
    })
    return stripQuoteHeadersHtml(root).innerHTML
  }
  const div = document.createElement('div')
  div.textContent = stripQuoteHeadersText(a.body || '')
  return div.innerHTML.replace(/^―――$/gm, '<hr class="tp-quote-sep">').replace(/\n/g, '<br>')
}

const fromCustomer = (a) => a.sender === 'Customer'
const typeLabel = (a) =>
  t({ email: 'Email', note: 'Note', phone: 'Phone', web: 'Web form', chat: 'Chat' }[a.type] || label(a.type || ''))

const sizeLabel = (bytes) =>
  bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`

// ----- saving ---------------------------------------------------------------

function flash(text, isError = false) {
  notice.value = { text, isError }
  setTimeout(() => (notice.value = null), isError ? 6000 : 2500)
}

async function save(field, changes, message = t('Saved')) {
  savingField.value = field
  try {
    const saved = await api.updateTicket(props.ticketId, changes)
    ticket.value = { ...ticket.value, ...saved }
    emit('updated', saved)
    flash(message)
    if (sideTab.value === 'history') loadHistory()
    return true
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else flash(t('Not saved: %s', e.message), true)
    return false
  } finally {
    savingField.value = ''
  }
}

function changeState(value) {
  const id = Number(value)
  const st = props.states.find((s) => s.id === id)
  const changes = { state_id: id }
  let msg = t('State set to %s', label(st?.name))
  if (isPendingState(st) && !isPending.value) {
    changes.pending_time = api.defaultPendingTime()
    msg = t('State set to %s, reminder tomorrow 09:00', label(st?.name))
  }
  save('state', changes, msg)
}
const changePriority = (value) =>
  save('priority', { priority_id: Number(value) }, t('Priority saved'))

function changeGroup(value) {
  const groupId = Number(value)
  const changes = { group_id: groupId }
  let msg = t('Moved to %s', groupOptions.value[groupId] || t('group'))
  const owner = agents.value.find((a) => a.id === ticket.value.owner_id)
  const ownerFits = owner && (owner.group_ids?.[groupId] || owner.group_ids?.[String(groupId)] || []).includes('full')
  if (ticket.value.owner_id !== 1 && !ownerFits) {
    changes.owner_id = 1
    msg = t('Moved to %s. Owner removed: they have no access to that group', groupOptions.value[groupId] || t('group'))
  }
  save('group', changes, msg)
}

const changeOwner = (ownerId) =>
  save('owner', { owner_id: ownerId }, ownerId === 1 ? t('Owner removed') : ownerId === props.meId ? t('Assigned to you') : t('Assigned to %s', userName(ownerId)))

// ----- reminder -------------------------------------------------------------

function at9(daysAhead, weekday = null) {
  const d = new Date()
  if (weekday !== null) {
    const diff = (weekday - d.getDay() + 7) % 7 || 7
    d.setDate(d.getDate() + diff)
  } else d.setDate(d.getDate() + daysAhead)
  d.setHours(9, 0, 0, 0)
  return d.toISOString()
}
const presets = [
  { label: 'Tomorrow', at: () => at9(1) },
  { label: 'In 3 days', at: () => at9(3) },
  { label: 'Next Monday', at: () => at9(0, 1) }, // labels go through t() in the template
]

const remindOpen = ref(false)
const remindRoot = ref(null)
function onRemindOutside(e) {
  if (remindRoot.value && !remindRoot.value.contains(e.target)) remindOpen.value = false
}
watch(remindOpen, (open) => {
  if (open) document.addEventListener('mousedown', onRemindOutside)
  else document.removeEventListener('mousedown', onRemindOutside)
})
const toggleRemind = () => (remindOpen.value = !remindOpen.value)

function setReminder(iso) {
  if (!iso) return
  const changes = { pending_time: iso }
  if (!isPending.value && reminderState.value) changes.state_id = reminderState.value.id
  save('reminder', changes, t('Reminder set for %s', fmt(iso)))
}

// <input type="datetime-local"> wants local "YYYY-MM-DDTHH:mm"
const localValue = computed(() => {
  if (!ticket.value?.pending_time) return ''
  const d = new Date(ticket.value.pending_time)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
})
const onCustomReminder = (e) => e.target.value && setReminder(new Date(e.target.value).toISOString())

// Deadline (migration 007): a plain date, "" clears it.
// A date field reports a valid date while the year is still being typed (0002, 0020,
// 0202 …): save on Enter or leaving the field, or after a pause, and only a real year.
let deadlineTimer
const deadlineOf = () => (ticket.value?.deadline ? String(ticket.value.deadline).slice(0, 10) : '')
function commitDeadline(el) {
  clearTimeout(deadlineTimer)
  if (el.validity?.badInput) return // half-typed date: wait
  const value = el.value
  if (value === deadlineOf()) return
  if (value && !(Number(value.slice(0, 4)) >= 1970)) return // year not typed yet
  save('deadline', { deadline: value || null }, value ? t('Deadline set for %s', fmtDate(`${value}T12:00:00`, { day: 'numeric', month: 'long' })) : t('Deadline removed'))
}
function onDeadlineInput(e) {
  clearTimeout(deadlineTimer)
  const el = e.target
  if (!el.value) return // cleared: saved when leaving the field
  deadlineTimer = setTimeout(() => commitDeadline(el), 1500)
}
onBeforeUnmount(() => clearTimeout(deadlineTimer))

// Repeat (RepeatPicker): weekdays, or every N months, and a time; the next ticket comes once this one is Done.
const changeRepeat = (changes) =>
  save('repeat', changes, isRepeating(changes) ? t('Repeat saved') : t("Doesn't repeat any more"))

// ----- tags -----------------------------------------------------------------

async function onAddTag(tag) {
  tagBusy.value = true
  tagList.value = [...tagList.value, tag]
  try {
    await api.addTag(props.ticketId, tag)
  } catch (e) {
    tagList.value = tagList.value.filter((t) => t !== tag)
    if (e instanceof api.NotLoggedIn) emit('login')
    else flash(t('Tag not added: %s', e.message), true)
  } finally {
    tagBusy.value = false
  }
}
async function onRemoveTag(tag) {
  tagBusy.value = true
  const before = tagList.value
  tagList.value = tagList.value.filter((t) => t !== tag)
  try {
    await api.removeTag(props.ticketId, tag)
  } catch (e) {
    tagList.value = before
    if (e instanceof api.NotLoggedIn) emit('login')
    else flash(t('Tag not removed: %s', e.message), true)
  } finally {
    tagBusy.value = false
  }
}

// ----- note with attachments -----------------------------------------------

const note = ref('') // HTML
const noteEl = ref(null)
const files = ref([]) // { filename, mimeType, size, data }
const sendingNote = ref(false)
const fileInput = ref(null)
const dragOver = ref(false)

function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] || '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}
async function addFiles(list) {
  for (const f of Array.from(list || [])) {
    if (f.size > MAX_FILE_MB * 1048576) {
      flash(t('%s is larger than %s MB', f.name, MAX_FILE_MB), true)
      continue
    }
    files.value.push({ filename: f.name, mimeType: f.type || 'application/octet-stream', size: f.size, data: await readFile(f) })
  }
  if (fileInput.value) fileInput.value.value = ''
}
function onDropFiles(e) {
  dragOver.value = false
  addFiles(e.dataTransfer.files)
}
const removeFile = (i) => files.value.splice(i, 1)

// ----- note draft (this browser) ----------------------------------------------
// What is typed in the note box (and its files) is kept per agent and ticket, so
// closing the pop-up, opening another ticket or reloading loses nothing. Saved as
// you type and when the panel goes; cleared once the note is added or emptied.
// Drafts not touched for 30 days are dropped.
const DRAFT_PREFIX = 'board-note:'
const DRAFT_DAYS = 30
const draftKey = `${DRAFT_PREFIX}${props.meId || 0}:${props.ticketId}`
const noteEmpty = () => !toBody(note.value).replace(/<p><br><\/p>/g, '').trim() && !files.value.length

function saveDraft() {
  clearTimeout(draftTimer)
  try {
    if (noteEmpty()) return localStorage.removeItem(draftKey)
    const draft = { html: note.value, files: files.value, savedAt: Date.now() }
    try {
      localStorage.setItem(draftKey, JSON.stringify(draft))
    } catch {
      // Too big for the browser's storage (files, pasted images): keep the text at least.
      localStorage.setItem(draftKey, JSON.stringify({
        ...draft, files: [], html: draft.html.replace(/<img[^>]+src="data:[^>]*>/g, ''),
      }))
    }
  } catch { /* storage blocked or full */ }
}
function loadDraft() {
  try {
    const cutoff = Date.now() - DRAFT_DAYS * 86400000
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (!key?.startsWith(DRAFT_PREFIX) || key === draftKey) continue
      const old = JSON.parse(localStorage.getItem(key) || 'null')
      if (!old || !(old.savedAt > cutoff)) localStorage.removeItem(key)
    }
    const d = JSON.parse(localStorage.getItem(draftKey) || 'null')
    if (!d) return
    if (typeof d.html === 'string') note.value = d.html
    if (Array.isArray(d.files)) files.value = d.files.filter((f) => f && f.filename && typeof f.data === 'string')
  } catch { /* unreadable: start empty */ }
}
loadDraft()

let draftTimer
watch([note, files], () => {
  clearTimeout(draftTimer)
  draftTimer = setTimeout(saveDraft, 400)
}, { deep: true })
// Closing the pop-up, switching tickets, or leaving/reloading the page.
window.addEventListener('pagehide', saveDraft)
onBeforeUnmount(() => {
  window.removeEventListener('pagehide', saveDraft)
  saveDraft()
})

// Mentions: agents with any access to the ticket's group.
const canSee = (u) => (u.group_ids?.[ticket.value?.group_id] || u.group_ids?.[String(ticket.value?.group_id)] || []).length > 0
const mentionable = computed(() => agents.value.filter((u) => u.active !== false && canSee(u)))

async function sendNote() {
  const body = toBody(note.value)
  if (sendingNote.value || (!body && !files.value.length)) return
  sendingNote.value = true
  try {
    const saved = await api.addNote(props.ticketId, body || '(attachment)', files.value, canEdit.value)
    note.value = ''
    files.value = []
    if (hasMentions(body)) flash(t('Note added. Mentioned agents were notified'))
    thread.value = await api.articles(props.ticketId)
    emit('updated', { id: props.ticketId, updated_at: saved.updated_at || new Date().toISOString() })
    await nextTick()
    threadEnd.value?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else flash(t('Note not added: %s', e.message), true)
  } finally {
    sendingNote.value = false
    await nextTick()
    noteEl.value?.focus()
  }
}

// Reply: starts a note that quotes the comment (its text, without older quotes) and,
// for agents, mentions its author. Nothing is sent until the note is added.
const esc = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
async function startReply(a) {
  const div = document.createElement('div')
  div.innerHTML = bodyHtml(a)
  div.querySelectorAll('blockquote, .tp-quote-sep ~ *, .tp-quote-sep, img').forEach((el) => el.remove())
  div.querySelectorAll('br').forEach((br) => br.replaceWith('\n'))
  div.querySelectorAll('p, div, li, h1, h2, h3, tr').forEach((el) => el.append('\n'))
  let text = div.textContent.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (text.length > 600) text = `${text.slice(0, 600).replace(/\s+\S*$/, '')} …`
  const name = senderName(a) || a.sender
  const paras = text ? text.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('') : ''
  const quote = `<blockquote><p><strong>${esc(name)}</strong> · ${esc(fmt(a.created_at))}</p>${paras}</blockquote>`
  const author = canEdit.value && a.created_by_id !== props.meId && mentionable.value.find((u) => u.id === a.created_by_id)
  const start = author ? `<p><a data-mention-user-id="${Number(author.id)}">${esc(agentName(author))}</a> </p>` : '<p></p>'
  note.value = quote + start + (note.value || '')
  await nextTick()
  noteEl.value?.focus()
}

// ----- misc -----------------------------------------------------------------

function onMerged(target) {
  showMerge.value = false
  emit('merged', { sourceId: props.ticketId, target })
}

// Word export: this ticket, its checklist as requirements, linked tickets as sub-chapters.
const exportOpen = ref(false)
const stateNames = computed(() => Object.fromEntries(props.states.map((s) => [s.id, s.name])))
function onExported(n) {
  exportOpen.value = false
  flash(n > 1 ? t('Exported with %s linked tickets', n - 1) : t('Exported'))
}

async function copyLink() {
  const url = new URL(api.boardTicketUrl(props.ticketId, true), window.location.origin).href
  try {
    await navigator.clipboard.writeText(url)
    flash(t('Link copied'))
  } catch {
    flash(url)
  }
}
</script>

<template>
  <section
    ref="panel"
    class="tp"
    :class="`is-${mode}`"
    tabindex="-1"
    :aria-label="ticket ? `${t('Ticket')} ${ticket.number}: ${ticket.title}` : t('Ticket')"
    @keydown.esc="mode === 'drawer' && emit('close')"
  >
    <div v-if="loading && !ticket" class="tp-state">{{ t('Loading ticket') }}</div>
    <div v-else-if="error" class="tp-state">
      <p>{{ error }}</p>
      <div class="tp-state-actions">
        <button class="bd-btn" type="button" @click="load">{{ t('Try again') }}</button>
        <button v-if="mode === 'drawer'" class="bd-btn" type="button" @click="emit('close')">{{ t('Close') }}</button>
      </div>
    </div>

    <template v-else-if="ticket">
      <!-- Centre: ticket -->
      <div class="tp-main">
        <header class="tp-head">
          <div class="tp-crumbs">
            <p class="tp-crumb">{{ label(stateName) }} / #{{ ticket.number }}</p>
          </div>

          <h1 class="tp-title">{{ ticket.title }}</h1>

        </header>

        <div ref="scroller" class="tp-scroll">
          <ol v-show="!early" class="tp-thread">
            <li
              v-for="a in thread"
              :key="a.id"
              class="tp-article"
              :class="{ 'is-customer': fromCustomer(a), 'is-system': a.sender === 'System' }"
            >
              <div class="tp-bubble">
                <div class="tp-bubble-head">
                  <span
                    class="tp-avatar is-mini"
                    :style="a.sender === 'System' ? null : { background: avatarColor(initialsOf(senderName(a) || a.sender)) }"
                    aria-hidden="true"
                  >{{ initialsOf(senderName(a) || a.sender) }}</span>
                  <strong>{{ senderName(a) || a.sender }}</strong>
                  <time class="tp-ago" :datetime="a.created_at" :title="fmt(a.created_at)">{{ ago(a.created_at) }}</time>
                  <span v-if="a.to" class="tp-to">{{ t('to %s', a.to) }}</span>
                  <span v-else-if="fromCustomer(a) && groupName" class="tp-to" :title="groupShort.path">{{ t('to %s', groupShort.last) }}<span v-if="groupShort.parent" class="tp-group-parent">{{ groupShort.parent }}</span></span>
                  <button
                    v-if="canComment && a.sender !== 'System'"
                    type="button"
                    class="tp-quiet tp-split-btn tp-reply-btn"
                    :title="t('Reply to this comment')"
                    @click="startReply(a)"
                  >
                    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    {{ t('Reply') }}
                  </button>
                  <button
                    v-if="canCreate && a.sender !== 'System'"
                    type="button"
                    class="tp-quiet tp-split-btn"
                    :title="t('Create a ticket from this comment')"
                    @click="startSplit(a)"
                  >
                    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 8v8M8 12h8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
                    {{ t('Make ticket') }}
                  </button>
                </div>
                <div class="tp-content" v-html="bodyHtml(a)"></div>
                <ul v-if="a.attachments?.length" class="tp-files">
                  <li v-for="f in a.attachments" :key="f.id">
                    <a
                      :href="api.attachmentUrl(ticket.id, a.id, f.id)"
                      target="_blank"
                      rel="noopener"
                      @click="api.isPdf(f) && ($event.preventDefault(), api.openPdf(ticket.id, a.id, f.id))"
                    >
                      <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
                      {{ f.filename }} <span class="tp-file-size">{{ sizeLabel(Number(f.size) || 0) }}</span>
                    </a>
                  </li>
                </ul>
                <form v-if="splitId === a.id" class="tp-split" @submit.prevent="createFromArticle(a)" @keydown.esc.stop="cancelSplit">
                  <label class="tp-split-label" :for="`tp-split-${a.id}`">{{ t('New ticket from this comment') }}</label>
                  <input
                    :id="`tp-split-${a.id}`"
                    ref="splitInput"
                    v-model="splitTitle"
                    class="tp-split-input"
                    :placeholder="t('Title')"
                    :disabled="splitting"
                  />
                  <div class="tp-split-actions">
                    <span class="tp-hint">{{ t('Same group and customer, linked as a child') }}</span>
                    <button type="button" class="bd-btn" :disabled="splitting" @click="cancelSplit">{{ t('Cancel') }}</button>
                    <button type="submit" class="bd-btn is-primary" :disabled="splitting || !splitTitle.trim()">
                      {{ splitting ? t('Creating') : t('Create ticket') }}
                    </button>
                  </div>
                </form>
              </div>
            </li>
            <li ref="threadEnd" class="tp-thread-end" aria-hidden="true"></li>
          </ol>
          <div v-show="early" :id="mainSlot" class="tp-main-slot"></div>
        </div>

        <p v-if="!canComment" class="tp-readonly">{{ t('You can read this ticket, but not change it.') }}</p>
        <form
          v-else
          class="tp-compose"
          :class="{ 'is-drop': dragOver }"
          @submit.prevent="sendNote"
          @dragover.prevent="dragOver = true"
          @dragleave.self="dragOver = false"
          @drop.prevent="onDropFiles"
        >
          <div class="tp-compose-box">
            <RichText
              ref="noteEl"
              v-model="note"
              :label="canEdit ? t('Internal note') : t('Comment')"
              :placeholder="canEdit ? t('Only agents can see notes. Type @ to mention a colleague, or drop files here.') : t('Write a comment, or drop files here.')"
              :disabled="sendingNote"
              :agents="mentionable"
              :mentions="canEdit"
              :no-match="(q) => t('No agent with access to this ticket matches “%s”', q)"
              @submit="sendNote"
              @files="addFiles"
            />
            <ul v-if="files.length" class="tp-pending-files">
              <li v-for="(f, i) in files" :key="f.filename + i">
                {{ f.filename }} <span class="tp-file-size">{{ sizeLabel(f.size) }}</span>
                <button type="button" class="te-x" :aria-label="t('Remove %s', f.filename)" @click="removeFile(i)">
                  <svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>
                </button>
              </li>
            </ul>
            <div class="tp-compose-actions">
              <label class="bd-btn tp-attach">
                <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
                {{ t('Attach files') }}
                <input ref="fileInput" type="file" multiple hidden @change="addFiles($event.target.files)" />
              </label>
              <span class="tp-hint">Ctrl / ⌘ + Enter</span>
              <button class="bd-btn is-primary" type="submit" :disabled="sendingNote || (!note && !files.length)">
                {{ canEdit ? (sendingNote ? t('Adding note') : t('Add note')) : t('Add comment') }}
              </button>
            </div>
          </div>
        </form>
      </div>

      <!-- Right: details / history -->
      <aside class="tp-side" :aria-label="t('Ticket details')">
        <MergeBox v-if="showMerge" :ticket="ticket" :states="states" :agents="agents" @merged="onMerged" @cancel="showMerge = false" @login="emit('login')" />
        <LinkBox v-if="showLink" :ticket="ticket" :linked-ids="linkedIds" :states="states" :agents="agents" @linked="onLinked" @cancel="showLink = false" @login="emit('login')" />
        <div class="tp-side-actions">
          <button v-if="canEdit" class="tp-actbtn" type="button" @click="showLink = true">
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><circle cx="6" cy="5" r="2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="6" cy="19" r="2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="18" cy="7" r="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6 7v10M18 9c0 5-12 3-12 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
            {{ t('Link') }}
          </button>
          <button
            v-if="canEdit"
            class="tp-actbtn"
            type="button"
            :title="t('Merge into another ticket')"
            @click="showMerge = true"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 4v5a4 4 0 0 0 4 4h8M14 9l4 4-4 4M6 20v-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
            {{ t('Merge') }}
          </button>
          <span class="tp-side-actions-gap" aria-hidden="true"></span>
          <button
            class="tp-iconbtn is-boxed"
            type="button"
            :title="t('Export as a Word requirements document')"
            :aria-label="t('Export as a Word requirements document')"
            aria-haspopup="dialog"
            @click="exportOpen = true"
          >
            <WordIcon :size="16" />
          </button>
          <button class="tp-iconbtn is-boxed" type="button" :title="t('Copy link to this ticket')" :aria-label="t('Copy link to this ticket')" @click="copyLink">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <a
            v-if="mode === 'drawer'"
            class="tp-iconbtn is-boxed"
            :href="api.boardTicketUrl(ticketId, true)"
            target="_blank"
            rel="noopener"
            :title="t('Open as a page in a new tab')"
            :aria-label="t('Open as a page in a new tab')"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M14 4h6v6M20 4l-8 8M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </a>
          <button v-if="mode === 'drawer'" class="tp-iconbtn" type="button" :title="t('Close (Esc)')" :aria-label="t('Close ticket')" @click="emit('close')">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </button>
          <a v-else class="tp-iconbtn" :href="boardUrl" :title="t('Back to the board')" :aria-label="t('Back to the board')">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </a>
        </div>

        <div class="bd-seg is-track bd-seg-full" role="tablist">
          <button type="button" role="tab" class="bd-seg-btn" :aria-selected="sideTab === 'details'" :aria-pressed="sideTab === 'details'" @click="sideTab = 'details'">{{ t('Details') }}</button>
          <button type="button" role="tab" class="bd-seg-btn" :aria-selected="sideTab === 'linked'" :aria-pressed="sideTab === 'linked'" @click="sideTab = 'linked'">
            {{ t('Linked') }}<span v-if="links.length" class="tp-tab-count">{{ links.length }}</span>
          </button>
          <button type="button" role="tab" class="bd-seg-btn" :aria-selected="sideTab === 'history'" :aria-pressed="sideTab === 'history'" @click="sideTab = 'history'">{{ t('History') }}</button>
        </div>

        <div v-if="sideTab === 'details'" class="tp-side-scroll">
          <dl class="tp-plist">
            <div class="tp-prop">
              <dt><label for="tp-state">{{ t('State') }}</label></dt>
              <dd>
                <span class="tp-ghost-wrap has-dot" :class="`is-${toneOf(currentState)}`">
                  <span class="tp-dot" aria-hidden="true"></span>
                  <select id="tp-state" class="tp-ghost" :value="ticket.state_id" :disabled="!canEdit || savingField === 'state'" @change="changeState($event.target.value)">
                    <option v-for="s in states" :key="s.id" :value="s.id">{{ label(s.name) }}</option>
                  </select>
                </span>
              </dd>
            </div>

            <div class="tp-prop">
              <dt><label for="tp-priority">{{ t('Priority') }}</label></dt>
              <dd>
                <span class="tp-ghost-wrap">
                  <select id="tp-priority" class="tp-ghost" :class="{ 'is-high': isHigh }" :value="ticket.priority_id" :disabled="!canEdit || savingField === 'priority'" @change="changePriority($event.target.value)">
                    <option v-for="(name, id) in priorities" :key="id" :value="Number(id)">{{ label(name) }}</option>
                  </select>
                </span>
              </dd>
            </div>

            <div class="tp-prop">
              <dt id="tp-reminder-label">{{ t('Reminder') }}</dt>
              <dd ref="remindRoot" class="tp-remind">
                <button
                  type="button"
                  class="tp-ghost-btn"
                  :class="{ 'is-empty': !(isPending && ticket.pending_time) }"
                  aria-labelledby="tp-reminder-label"
                  :aria-expanded="remindOpen"
                  :disabled="!canEdit || savingField === 'reminder'"
                  @click="toggleRemind"
                >{{ isPending && ticket.pending_time ? fmt(ticket.pending_time) : t('Set reminder') }}</button>
                <div v-if="remindOpen" class="tp-pop" role="menu" @keydown.esc.stop="remindOpen = false">
                  <button
                    v-for="p in presets"
                    :key="p.label"
                    type="button"
                    role="menuitem"
                    class="tp-pop-item"
                    @click="setReminder(p.at()); remindOpen = false"
                  >
                    <span>{{ t(p.label) }}</span>
                    <span class="tp-pop-hint">{{ fmt(p.at()) }}</span>
                  </button>
                  <label class="tp-pop-custom">
                    <span>{{ t('Pick a date and time') }}</span>
                    <input
                      class="tp-datetime"
                      type="datetime-local"
                      :value="isPending ? localValue : ''"
                      @change="onCustomReminder($event); remindOpen = false"
                    />
                  </label>
                  <p v-if="!isPending" class="tp-pop-note">{{ t('Setting a reminder moves the ticket to Pending reminder.') }}</p>
                </div>
              </dd>
            </div>

            <div class="tp-prop">
              <dt><label for="tp-deadline">{{ t('Deadline') }}</label></dt>
              <dd>
                <input
                  id="tp-deadline"
                  class="tp-ghost tp-date"
                  :class="{ 'is-empty': !ticket.deadline }"
                  type="date"
                  :value="ticket.deadline ? String(ticket.deadline).slice(0, 10) : ''"
                  :disabled="!canEdit || savingField === 'deadline'"
                  @input="onDeadlineInput"
                  @blur="commitDeadline($event.target)"
                  @keydown.enter.prevent="commitDeadline($event.target)"
                />
              </dd>
            </div>

            <div class="tp-prop">
              <dt id="tp-repeat-label">{{ t('Repeat') }}</dt>
              <dd>
                <RepeatPicker
                  :days="ticket.repeat_days || []"
                  :months="ticket.repeat_months || ''"
                  :start="ticket.repeat_start ? String(ticket.repeat_start).slice(0, 10) : ''"
                  :time="ticket.repeat_time || ''"
                  :next-at="ticket.repeat_next_at || ''"
                  :from="ticket.repeated_from || ''"
                  :number="String(ticket.number || '')"
                  :disabled="!canEdit || savingField === 'repeat'"
                  labelledby="tp-repeat-label"
                  @change="changeRepeat"
                />
              </dd>
            </div>

            <div class="tp-prop is-top">
              <dt>{{ t('Group') }}</dt>
              <dd>
                <SearchSelect
                  :value="ticket.group_id"
                  :options="groupList"
                  :placeholder="t('No group')"
                  :search-label="t('Search groups')"
                  :empty-text="t('No groups match')"
                  :disabled="!canEdit || savingField === 'group'"
                  @change="changeGroup"
                />
              </dd>
            </div>

            <div class="tp-prop is-top">
              <dt>{{ t('Owner') }}</dt>
              <dd>
                <OwnerPicker
                  :owner-id="ticket.owner_id"
                  :group-id="ticket.group_id"
                  :me-id="meId"
                  :agents="agents"
                  :disabled="!canEdit || savingField === 'owner'"
                  @change="changeOwner"
                />
              </dd>
            </div>

            <div class="tp-prop is-top">
              <dt>{{ t('Tags') }}</dt>
              <dd :class="{ 'is-locked': !canEdit }"><TagEditor :tags="tagList" :busy="tagBusy || !canEdit" @add="onAddTag" @remove="onRemoveTag" /></dd>
            </div>
          </dl>

          <section class="tp-person" :aria-label="t('Customer')">
            <p class="tp-person-label">{{ t('Customer') }}</p>
            <div class="tp-person-row">
              <span class="tp-avatar is-customer is-small" aria-hidden="true">{{ initialsOf(userName(ticket.customer_id)) }}</span>
              <div class="tp-person-text">
                <strong>{{ userName(ticket.customer_id) || t('Unknown customer') }}</strong>
                <a v-if="customer?.email" :href="`mailto:${customer.email}`">{{ customer.email }}</a>
                <span v-if="orgName">{{ orgName }}</span>
              </div>
            </div>
          </section>

          <div :id="sideSlot"></div>
        </div>

        <div v-else-if="sideTab === 'linked'" class="tp-side-scroll tp-linked-tab">
          <LinkedTickets
            :groups="linkGroups"
            :states="states"
            :agents="agents"
            :can-edit="canEdit"
            :mode="mode"
            :unlinking="unlinking"
            :move="moveLink"
            :flash-ids="flashLinkIds"
            empty-hint
            :ticket-id="ticketId"
            @open="(id) => emit('open', id)"
            @map="emit('map', ticketId)"
            @unlink="unlink"
          />
        </div>

        <div v-else class="tp-side-scroll">
          <HistoryList :entries="historyEntries" :users="historyUsers" :loading="historyLoading" />
        </div>

        <!-- Checklist and linked tickets: in Details, or under the description until the first comment. -->
        <Teleport v-if="early || sideTab === 'details'" defer :to="`#${early ? mainSlot : sideSlot}`">
          <section v-if="checklistOn" class="tp-person tp-cl-section" :aria-label="t('Checklist')">
            <p class="tp-person-label">{{ t('Checklist') }}</p>
            <fieldset class="tp-lock" :disabled="!canEdit">
              <ChecklistPanel
                :ticket-id="ticketId"
                :checklist="checklist"
                :loading="checklistLoading"
                :load-error="checklistError"
                @update="onChecklistUpdate"
                @created="onChecklistLinked"
                @error="(text) => flash(text, true)"
                @login="emit('login')"
                @open="(id) => emit('open', id)"
                @retry="loadChecklist"
                :can-make-ticket="canCreate"
                :making-ticket-id="makingTicketId"
                @to-ticket="itemToTicket"
              />
            </fieldset>
          </section>

          <LinkedTickets
            :groups="linkGroups"
            :states="states"
            :agents="agents"
            :can-edit="canEdit"
            :mode="mode"
            :unlinking="unlinking"
            :move="moveLink"
            :flash-ids="flashLinkIds"
            :ticket-id="ticketId"
            @open="(id) => emit('open', id)"
            @map="emit('map', ticketId)"
            @unlink="unlink"
          />
        </Teleport>

        <footer class="tp-side-foot">
          <p class="tp-stamp">{{ t('Created %s', fmt(ticket.created_at)) }}<br />{{ t('Updated %s', fmt(ticket.updated_at)) }}</p>
        </footer>
      </aside>
    </template>

    <ExportDialog
      v-if="exportOpen && ticket"
      :ids="[ticket.id]"
      :state-names="stateNames"
      :group-names="groupNames"
      :heading="`#${ticket.number}`"
      @close="exportOpen = false"
      @done="onExported"
      @login="exportOpen = false; emit('login')"
    />
    <div v-if="notice" class="tp-notice" :class="{ 'is-error': notice.isError }" role="status">{{ notice.text }}</div>
  </section>
</template>
