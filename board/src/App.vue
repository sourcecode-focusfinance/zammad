<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as api from './api.js'
import TicketCard from './TicketCard.vue'
import TicketPanel from './TicketPanel.vue'
import TicketMap from './TicketMap.vue'
import CreateTicket from './CreateTicket.vue'
import GroupFilter from './GroupFilter.vue'
import ExportDialog from './ExportDialog.vue'
import WordIcon from './WordIcon.vue'
import MapIcon from './MapIcon.vue'
import { fmtTime, t, tName, useUserLocale } from './i18n.js'
import { isClosed, isHidden, isPending, laneRank, toneOf as stateTone } from './states.js'

const REFRESH_MS = 20000
const CLOSED_LIMIT = 25
const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'mine', label: 'Mine' },
  { id: 'unassigned', label: 'No owner' },
]

const status = ref('loading') // loading | ready | login | error
const errorMessage = ref('')
const me = ref(null)
const states = ref([])
const priorities = ref({})
const priorityColors = ref({}) // priority id -> Zammad's ui_color
const groupNames = ref({})
const groupList = ref([]) // [{ id, name, active, shared_drafts }] for the new-ticket form
const access = ref({}) // group id -> the user's access levels
const users = ref({})
const orgs = ref({})
const tickets = ref([])
const lastSync = ref(null)
const checklistsOn = ref(false)
const progress = ref({}) // ticketId -> { done, total }

const filter = ref('all') // all | mine | unassigned
const search = ref('')
// Group filter: chosen group ids (empty = all), remembered in this browser.
const groupFilter = ref((() => {
  try { return JSON.parse(localStorage.getItem('board-groups')) || [] } catch { return [] }
})())
watch(groupFilter, (ids) => localStorage.setItem('board-groups', JSON.stringify(ids)))
const dragging = ref(null) // ticket id
const dropTarget = ref(null) // state id
const saving = ref(new Set())
const toast = ref(null)
const justMoved = ref(null) // ticket id, briefly highlighted after a move
const theme = ref(document.documentElement.dataset.theme || '')

// ----- ticket detail (URL: ?ticket=ID = pop-up over the board; &view=page = the ticket page) -----
const openId = ref(null)
const pageMode = ref(false)
const mapMode = ref(false) // &view=map: the ticket's relation map
api.finishSignIn() // back from Zammad's sign-in: clean the URL before reading it
function readUrl() {
  const q = new URLSearchParams(window.location.search)
  openId.value = Number(q.get('ticket')) || null
  pageMode.value = q.get('view') === 'page' && !!openId.value
  mapMode.value = q.get('view') === 'map'
}
readUrl()
window.addEventListener('popstate', readUrl)

function openTicket(id) {
  if (openId.value === id) return
  history.pushState(null, '', api.boardTicketUrl(id, pageMode.value))
  readUrl()
}
function openMap(id = null) {
  history.pushState(null, '', id ? api.boardMapUrl(id) : api.boardMapUrl())
  readUrl()
}
// From the map: a ticket opens as its own page.
function openPage(id) {
  history.pushState(null, '', api.boardTicketUrl(id, true))
  readUrl()
}
// The map's pop-up (not in the URL: the map keeps its own ?ticket= to point at).
const mapPanelId = ref(null)
const mapRef = ref(null)
const mapPanelSeen = new Set() // tickets opened in the pop-up: their links are read again on close
watch(mapMode, (on) => { if (!on) { mapPanelId.value = null; mapPanelSeen.clear() } })
function openMapPanel(id) {
  mapPanelId.value = id
  mapPanelSeen.add(id)
}
function closeMapPanel() {
  mapPanelId.value = null
  for (const id of mapPanelSeen) mapRef.value?.refreshLinks(id)
  mapPanelSeen.clear()
}
async function onMapMerged({ sourceId, target }) {
  tickets.value = tickets.value.filter((t) => t.id !== sourceId)
  openMapPanel(target.id)
  showToast(t('Merged into #%s', target.number))
  try { await refreshTickets() } catch { /* next auto refresh will catch up */ }
}
function goBoard() {
  history.pushState(null, '', window.location.pathname)
  readUrl()
}
function closeTicket() {
  history.pushState(null, '', window.location.pathname)
  readUrl()
}
// After a merge: the source ticket is gone from the board; show the target instead.
async function onMerged({ sourceId, target }) {
  tickets.value = tickets.value.filter((t) => t.id !== sourceId)
  history.replaceState(null, '', api.boardTicketUrl(target.id, pageMode.value))
  readUrl()
  showToast(t('Merged into #%s', target.number))
  try { await refreshTickets() } catch { /* next auto refresh will catch up */ }
}
// Checklist progress for the cards; runs in the background after each refresh.
async function refreshProgress() {
  if (!checklistsOn.value) return
  try {
    progress.value = await api.checklistProgress(tickets.value)
  } catch (e) {
    if (e instanceof api.NotLoggedIn) status.value = 'login'
  }
}
// Tags of the board's tickets, for the search; loaded in the background after each refresh.
const tagsById = ref({}) // ticketId -> ['tag', ...]
let overviewId = null
async function refreshTags() {
  if (!overviewId) return
  try {
    tagsById.value = await api.boardTags(overviewId)
  } catch (e) {
    if (e instanceof api.NotLoggedIn) status.value = 'login'
    // otherwise: search keeps working without tags
  }
}
function onProgress({ ticketId, progress: p }) {
  const next = { ...progress.value }
  if (p && p.total) next[ticketId] = p
  else delete next[ticketId]
  progress.value = next
}

// ----- new ticket (pop-up form; "c" or the toolbar button) -----
const createOpen = ref(false)
const createStateId = ref(null)
let createOpener = null
function openCreate(stateId = null) {
  if (status.value !== 'ready' || !createGroups.value.length) return
  createOpener = document.activeElement
  createStateId.value = stateId
  createOpen.value = true
}
function closeCreate() {
  createOpen.value = false
  createOpener?.focus?.()
}
async function onCreated({ ticket, checklistError }) {
  createOpen.value = false
  if (checklistError) showToast(t("Created #%s, but the checklist wasn't added: %s", ticket.number, checklistError), true)
  else showToast(t('Created #%s', ticket.number))
  try { await refreshTickets() } catch (e) { if (e instanceof api.NotLoggedIn) status.value = 'login' }
  openTicket(ticket.id)
}

async function onTicketUpdated(saved) {
  const t = tickets.value.find((x) => x.id === saved.id)
  if (t) return Object.assign(t, saved)
  // Not on the board (e.g. made from a comment): the overviews decide if it belongs there.
  try { await refreshTickets() } catch { /* next auto refresh will catch up */ }
}

// ----- data loading -------------------------------------------------------

// Same rule as Zammad: editing a ticket takes "change" access to its group.
const canEdit = (t) => api.hasAccess(access.value, t.group_id, 'change')

async function loadAccess() {
  access.value = await api.groupAccess(me.value)
  // Forget chosen groups the user can't see (any more).
  const kept = groupFilter.value.filter((id) => filterGroups.value.some((g) => g.id === id))
  if (kept.length !== groupFilter.value.length) groupFilter.value = kept
}

async function loadAll() {
  try {
    me.value = await api.currentUser()
    await useUserLocale(me.value)
    const [st, pr, gr] = await Promise.all([api.ticketStates(), api.ticketPriorities(), api.groups()])
    states.value = st
    priorities.value = Object.fromEntries(pr.map((p) => [p.id, p.name]))
    priorityColors.value = Object.fromEntries(pr.map((p) => [p.id, p.ui_color || '']))
    groupNames.value = Object.fromEntries(gr.map((g) => [g.id, g.name]))
    groupList.value = gr.map((g) => ({ id: g.id, name: g.name, active: g.active, shared_drafts: g.shared_drafts }))
    await loadAccess()
    checklistsOn.value = await api.checklistEnabled()
    await refreshTickets()
    status.value = 'ready'
  } catch (e) {
    if (e instanceof api.NotLoggedIn) status.value = 'login'
    else {
      status.value = 'error'
      errorMessage.value = e.message
    }
  }
}

// The board shows what is in the user's "Board" overview, from groups they can read, plus
// the tickets they are the customer of. Without this, colleagues sharing an organization
// would get each other's tickets from groups they have no access to.
const canSee = (t) => t.customer_id === me.value.id || api.hasAccess(access.value, t.group_id, 'read', 'overview')

async function refreshTickets() {
  const ov = await api.boardTickets()
  // Keep local optimistic state for tickets still being saved.
  const pending = new Map(tickets.value.filter((t) => saving.value.has(t.id)).map((t) => [t.id, t]))
  tickets.value = ov.tickets.filter(canSee).map((t) => pending.get(t.id) || t)
  users.value = { ...users.value, ...ov.users }
  orgs.value = { ...orgs.value, ...ov.organizations }
  lastSync.value = new Date()
  overviewId = ov.overviewId
  refreshProgress()
  refreshTags()
}

let timer
onMounted(() => {
  loadAll()
  timer = setInterval(async () => {
    if (status.value !== 'ready' || dragging.value || document.hidden) return
    try {
      await refreshTickets()
    } catch (e) {
      if (e instanceof api.NotLoggedIn) status.value = 'login'
    }
  }, REFRESH_MS)
})
onBeforeUnmount(() => clearInterval(timer))

// The agent may change their language in Zammad: pick it up when they come back to this tab.
async function recheckUser() {
  if (status.value !== 'ready' || document.hidden) return
  try {
    me.value = await api.currentUser()
    useUserLocale(me.value)
    await loadAccess()
  } catch (e) {
    if (e instanceof api.NotLoggedIn) status.value = 'login'
  }
}
window.addEventListener('focus', recheckUser)
onBeforeUnmount(() => window.removeEventListener('focus', recheckUser))

// ----- derived view -------------------------------------------------------

const columns = computed(() => {
  const visible = states.value.filter((s) => s.active && !isHidden(s))
  return [...visible].sort((a, b) => laneRank(a) - laneRank(b) || a.id - b.id)
})

function userName(id) {
  const u = users.value[id]
  if (!u) return ''
  const name = [u.firstname, u.lastname].filter((x) => x && x !== '-').join(' ')
  return name || u.email || u.login || ''
}
function ownerOf(tk) {
  if (!tk.owner_id || tk.owner_id === 1) return null // user 1 is Zammad's "no owner"
  const name = userName(tk.owner_id) || t('User %s', tk.owner_id)
  const initials = name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase()
  return { name, initials }
}

// A group covers its subgroups ("Support" also matches "Support::IT").
const inGroup = (t, gid) => {
  const name = groupNames.value[gid]
  const own = groupNames.value[t.group_id]
  return t.group_id === gid || (!!name && !!own && own.startsWith(`${name}::`))
}
const groupFilterOn = computed(() => groupFilter.value.some((id) => groupNames.value[id]))
const inChosenGroups = (t) => !groupFilterOn.value || groupFilter.value.some((id) => inGroup(t, id))

// Owner filter + search, before the group filter (the group menu counts from this).
const ownerAndSearch = computed(() => {
  const q = search.value.trim().toLowerCase()
  return tickets.value.filter((t) => {
    if (filter.value === 'mine' && t.owner_id !== me.value?.id) return false
    if (filter.value === 'unassigned' && ownerOf(t)) return false
    if (!q) return true
    return (
      t.title.toLowerCase().includes(q) ||
      String(t.number).includes(q) ||
      userName(t.customer_id).toLowerCase().includes(q) ||
      (users.value[t.customer_id]?.email || '').toLowerCase().includes(q) ||
      (ownerOf(t)?.name || '').toLowerCase().includes(q) ||
      (t.owner_id !== 1 && (users.value[t.owner_id]?.email || '').toLowerCase().includes(q)) ||
      (orgs.value[t.organization_id]?.name || '').toLowerCase().includes(q) ||
      (tagsById.value[t.id] || []).some((tag) => tag.toLowerCase().includes(q))
    )
  })
})
const filtered = computed(() => ownerAndSearch.value.filter(inChosenGroups))

const groupsWith = (...levels) =>
  groupList.value.filter((g) => g.active !== false && api.hasAccess(access.value, g.id, ...levels))
// The filter lists the groups the user can read, plus their parents so subgroups sit under
// the right one. Not every group on the board: as a customer, the user also gets tickets
// from groups they have no access to.
const filterGroups = computed(() => {
  const names = groupsWith('read', 'overview').map((g) => g.name)
  return groupList.value.filter((g) => names.some((n) => n === g.name || n.startsWith(`${g.name}::`)))
})
// Same rules as Zammad's own forms.
const createGroups = computed(() => groupsWith('create'))
const moveGroupIds = computed(() => groupsWith('create', 'change').map((g) => g.id))
const groupCounts = computed(() =>
  Object.fromEntries(filterGroups.value.map((g) => [g.id, ownerAndSearch.value.filter((t) => inGroup(t, g.id)).length])),
)

const byState = computed(() => {
  const map = Object.fromEntries(columns.value.map((c) => [c.id, []]))
  for (const t of filtered.value) map[t.state_id]?.push(t)
  for (const list of Object.values(map)) list.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))
  return map
})

function visibleIn(col) {
  const list = byState.value[col.id] || []
  return isClosed(col) ? list.slice(0, CLOSED_LIMIT) : list
}

const counts = computed(() => {
  const list = tickets.value.filter(inChosenGroups)
  return {
    all: list.length,
    mine: list.filter((t) => t.owner_id === me.value?.id).length,
    unassigned: list.filter((t) => !ownerOf(t)).length,
  }
})

// Board lanes: pending is grey. The ticket page uses indigo for pending.
const toneOf = (s) => stateTone(s, { pendingTone: 'grey' })
const pageTone = (s) => stateTone(s)
const label = tName // state names in the agent's language

// Share of (filtered) tickets per state, for the flow bar.
const flow = computed(() => {
  const total = filtered.value.length
  return columns.value
    .map((c) => ({ id: c.id, name: c.name, tone: toneOf(c), n: (byState.value[c.id] || []).length }))
    .filter((s) => s.n > 0)
    .map((s) => ({ ...s, pct: total ? (s.n / total) * 100 : 0 }))
})

// Left list in the split view: non-empty states only.
const listGroups = computed(() =>
  columns.value
    .map((c) => ({ ...c, tickets: visibleIn(c) }))
    .filter((g) => g.tickets.length || g.id === tickets.value.find((t) => t.id === openId.value)?.state_id),
)

// "/" focuses the search box, "c" opens a new ticket (unless you're already typing somewhere).
const searchInput = ref(null)
function onGlobalKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  if (e.key !== '/' && e.key !== 'c') return
  const tag = (e.target.tagName || '').toLowerCase()
  if (['input', 'textarea', 'select'].includes(tag) || e.target.isContentEditable) return
  if (e.key === 'c') {
    if (pageMode.value || mapMode.value || openId.value || createOpen.value) return
    e.preventDefault()
    openCreate()
    return
  }
  e.preventDefault()
  searchInput.value?.focus()
}
window.addEventListener('keydown', onGlobalKey)

const boardHome = window.location.pathname

const refreshing = ref(false)
async function manualRefresh() {
  refreshing.value = true
  try {
    await refreshTickets()
  } catch (e) {
    if (e instanceof api.NotLoggedIn) status.value = 'login'
    else showToast(t("Couldn't refresh: %s", e.message), true)
  } finally {
    refreshing.value = false
  }
}

// ----- drag & drop --------------------------------------------------------

function onDragStart(e, t) {
  dragging.value = t.id
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', String(t.id))
  // A clean, solid copy of the card as the drag image (the browser's own
  // snapshot picks up whatever is behind the card and looks washed out).
  const card = e.currentTarget
  const rect = card.getBoundingClientRect()
  const ghost = card.cloneNode(true)
  ghost.classList.add('bd-ghost')
  ghost.style.width = `${rect.width}px`
  document.body.appendChild(ghost)
  e.dataTransfer.setDragImage(ghost, e.clientX - rect.left, e.clientY - rect.top)
  requestAnimationFrame(() => ghost.remove())
}
function onLaneLeave(e) {
  // Ignore moves between the lane's own children.
  if (!e.currentTarget.contains(e.relatedTarget)) dropTarget.value = null
}
function onDragEnd() {
  dragging.value = null
  dropTarget.value = null
}

async function onDrop(e, col) {
  const id = Number(e.dataTransfer.getData('text/plain'))
  onDragEnd()
  const tk = tickets.value.find((x) => x.id === id)
  if (!tk || tk.state_id === col.id) return

  const changes = { state_id: col.id }
  if (isPending(col)) {
    changes.pending_time = api.defaultPendingTime()
  }

  const before = { ...tk }
  Object.assign(tk, changes, { updated_at: new Date().toISOString() })
  saving.value = new Set(saving.value).add(id)
  try {
    const saved = await api.updateTicket(id, changes)
    Object.assign(tk, saved)
    justMoved.value = id
    setTimeout(() => { if (justMoved.value === id) justMoved.value = null }, 1400)
    showToast(changes.pending_time
      ? t('Moved #%s to %s, reminder set for tomorrow 09:00', tk.number, label(col.name))
      : t('Moved #%s to %s', tk.number, label(col.name)))
  } catch (err) {
    Object.assign(tk, before)
    if (err instanceof api.NotLoggedIn) status.value = 'login'
    else showToast(t("Couldn't move #%s: %s", tk.number, err.message), true)
  } finally {
    const next = new Set(saving.value)
    next.delete(id)
    saving.value = next
  }
}

// ----- misc ---------------------------------------------------------------

// Word export of the tickets on the board, as they are filtered, in the board's order.
const exportOpen = ref(false)
const exportIds = computed(() => columns.value.flatMap((c) => visibleIn(c).map((tk) => tk.id)))
const stateNames = computed(() => Object.fromEntries(states.value.map((s) => [s.id, s.name])))
function onExported(n) {
  exportOpen.value = false
  showToast(n === 1 ? t('Exported') : t('Exported %s tickets', n))
}

let toastTimer
function showToast(text, isError = false) {
  toast.value = { text, isError }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = null), isError ? 6000 : 3000)
}

function toggleTheme() {
  const dark =
    theme.value === 'dark' || (!theme.value && matchMedia('(prefers-color-scheme: dark)').matches)
  theme.value = dark ? 'light' : 'dark'
  document.documentElement.dataset.theme = theme.value
  localStorage.setItem('board-theme', theme.value)
}

const draggingTicket = computed(() => tickets.value.find((t) => t.id === dragging.value))
const syncLabel = computed(() =>
  lastSync.value ? fmtTime(lastSync.value) : '',
)
</script>

<template>
  <!-- Top bar, shared by the board and the ticket page -->
  <header class="pg-topbar">
    <a class="pg-brand" :href="boardHome" :title="t('Back to the board')">
      <span class="pg-mark" aria-hidden="true">S</span>
      <span class="pg-brand-name">{{ t('Support board') }}</span>
    </a>
    <nav class="pg-nav" :aria-label="t('Views')">
      <a class="pg-nav-link" :href="boardHome" :aria-current="!mapMode && !pageMode ? 'page' : undefined" @click.exact.prevent="goBoard">{{ t('Board') }}</a>
      <a class="pg-nav-link" :href="api.boardMapUrl()" :aria-current="mapMode ? 'page' : undefined" @click.exact.prevent="openMap()"><MapIcon :size="14" />{{ t('Map') }}</a>
    </nav>
    <label class="pg-search">
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m16 16 4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      <input ref="searchInput" v-model="search" type="search" :placeholder="t('Search tickets, customers, assignees, organisations, tags')" :aria-label="t('Search tickets, customers, assignees, organisations, tags')" />
      <kbd>/</kbd>
    </label>
    <div class="pg-right">
      <button v-if="status === 'ready' && createGroups.length" class="bd-btn is-primary pg-new" type="button" :title="t('New ticket (C)')" aria-keyshortcuts="c" @click="openCreate()">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
        {{ t('New ticket') }}
      </button>
      <button class="pg-icon" type="button" :title="t('Switch light or dark')" :aria-label="t('Switch light or dark')" @click="toggleTheme">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></svg>
      </button>
      <a class="pg-icon pg-zammad" :href="api.zammadHomeUrl()" :title="t('Open Zammad')" :aria-label="t('Open Zammad')">
        <img :src="api.zammadLogoUrl()" alt="" width="20" height="17" />
      </a>
    </div>
  </header>

  <!-- ================= Relation map (?view=map) ================= -->
  <template v-if="mapMode">
    <main class="bd-main is-page is-map">
      <section v-if="status === 'login'" class="bd-center">
        <div class="bd-gate">
          <h2>{{ t('Sign in to Zammad to see this ticket') }}</h2>
          <div class="bd-gate-actions">
            <button class="bd-btn is-primary" type="button" @click="api.signIn()">{{ t('Sign in') }}</button>
          </div>
        </div>
      </section>
      <section v-else-if="status === 'error'" class="bd-center">
        <div class="bd-gate">
          <h2>{{ t("The ticket couldn't load") }}</h2>
          <p>{{ t('Zammad answered: %s', errorMessage) }}</p>
          <div class="bd-gate-actions"><button class="bd-btn is-primary" type="button" @click="loadAll">{{ t('Try again') }}</button></div>
        </div>
      </section>
      <section v-else-if="status === 'loading'" class="bd-center bd-loading">{{ t('Loading ticket') }}</section>
      <TicketMap
        v-else
        key="map"
        :focus-id="openId"
        :board="tickets"
        :states="states"
        :access="access"
        :me-id="me?.id"
        ref="mapRef"
        @updated="onTicketUpdated"
        @open="openPage"
        @details="openMapPanel"
        @login="status = 'login'"
      />
    </main>

    <!-- The board's pop-up, over the map -->
    <Transition name="tp-slide">
      <div v-if="status === 'ready' && mapPanelId" class="tp-layer">
        <div class="tp-scrim" @click="closeMapPanel"></div>
        <TicketPanel
          :key="mapPanelId"
          :ticket-id="mapPanelId"
          mode="drawer"
          :states="columns"
          :priorities="priorities"
          :group-names="groupNames"
          :move-group-ids="moveGroupIds"
          :access="access"
          :me-id="me?.id"
          @close="closeMapPanel"
          @merged="onMapMerged"
          @updated="onTicketUpdated"
          @progress="onProgress"
          @open="openMapPanel"
          @map="(id) => { closeMapPanel(); openMap(id) }"
          @login="status = 'login'"
        />
      </div>
    </Transition>
  </template>

  <!-- ================= Ticket page (?view=page) ================= -->
  <template v-else-if="pageMode">

    <main class="bd-main is-page">
      <section v-if="status === 'login'" class="bd-center">
        <div class="bd-gate">
          <h2>{{ t('Sign in to Zammad to see this ticket') }}</h2>
          <p>{{ api.canSignInHere() ? t('The board uses your Zammad session, including single sign-on. Sign in and you will come straight back here.') : t('The board uses your Zammad session, including single sign-on. Sign in, then come back to this tab.') }}</p>
          <div class="bd-gate-actions">
            <button class="bd-btn is-primary" type="button" @click="api.signIn()">{{ t('Sign in') }}</button>
          </div>
        </div>
      </section>
      <section v-else-if="status === 'error'" class="bd-center">
        <div class="bd-gate">
          <h2>{{ t("The ticket couldn't load") }}</h2>
          <p>{{ t('Zammad answered: %s', errorMessage) }}</p>
          <div class="bd-gate-actions"><button class="bd-btn is-primary" type="button" @click="loadAll">{{ t('Try again') }}</button></div>
        </div>
      </section>
      <section v-else-if="status === 'loading'" class="bd-center bd-loading">{{ t('Loading ticket') }}</section>

      <div v-else class="pg-split">
        <aside class="pg-listpane" :aria-label="t('Tickets')">
          <div class="bd-seg is-track bd-seg-full" role="group" :aria-label="t('Show tickets')">
            <button
              v-for="f in FILTERS"
              :key="f.id"
              type="button"
              class="bd-seg-btn"
              :aria-pressed="filter === f.id"
              @click="filter = f.id"
            >{{ t(f.label) }} · {{ counts[f.id] }}</button>
          </div>
          <div class="pg-listscroll">
            <section v-for="g in listGroups" :key="g.id" class="pg-listgroup" :class="`is-${pageTone(g)}`">
              <h2 class="pg-listhead"><span class="pg-listdot"></span>{{ label(g.name) }} <span class="pg-listcount">{{ g.tickets.length }}</span></h2>
              <TicketCard
                v-for="tk in g.tickets"
                :key="tk.id"
                compact
                :ticket="tk"
                :customer="userName(tk.customer_id)"
                :owner="ownerOf(tk)"
                :group="groupNames[tk.group_id] || t('Group %s', tk.group_id)"
                :priority="priorities[tk.priority_id] || ''"
                :checklist="progress[tk.id]"
                :pending="isPending(g)"
                :done="isClosed(g)"
                :selected="openId === tk.id"
                @open="openTicket(tk.id)"
              />
            </section>
            <p v-if="!listGroups.length" class="bd-lane-empty">{{ t('No tickets match') }}</p>
          </div>
        </aside>

        <TicketPanel
          :key="openId"
          :ticket-id="openId"
          mode="page"
          :states="columns"
          :priorities="priorities"
          :group-names="groupNames"
          :move-group-ids="moveGroupIds"
          :access="access"
          :me-id="me?.id"
          :board-url="boardHome"
          @merged="onMerged"
          @updated="onTicketUpdated"
          @progress="onProgress"
          @open="openTicket"
          @map="openMap"
          @login="status = 'login'"
        />
      </div>
    </main>
  </template>

  <!-- ================= Board ================= -->
  <template v-else>

    <main class="bd-main is-page is-board">
      <section v-if="status === 'login'" class="bd-center">
        <div class="bd-gate">
          <h2>{{ t('Sign in to Zammad to see the board') }}</h2>
          <p>{{ api.canSignInHere() ? t('The board uses your Zammad session, including single sign-on. Sign in and you will come straight back here.') : t('The board uses your Zammad session, including single sign-on. Sign in, then come back to this tab.') }}</p>
          <div class="bd-gate-actions">
            <button class="bd-btn is-primary" type="button" @click="api.signIn()">{{ t('Sign in') }}</button>
          </div>
        </div>
      </section>

      <section v-else-if="status === 'error'" class="bd-center">
        <div class="bd-gate">
          <h2>{{ t("The board couldn't load tickets") }}</h2>
          <p>{{ t('Zammad answered: %s', errorMessage) }}</p>
          <div class="bd-gate-actions"><button class="bd-btn is-primary" type="button" @click="loadAll">{{ t('Try again') }}</button></div>
        </div>
      </section>

      <section v-else-if="status === 'loading'" class="bd-center bd-loading">{{ t('Loading tickets') }}</section>

      <template v-else>
        <div class="bd-toolbar">
          <div class="bd-seg" role="group" :aria-label="t('Show tickets')">
            <button
              v-for="f in FILTERS"
              :key="f.id"
              type="button"
              class="bd-seg-btn"
              :aria-pressed="filter === f.id"
              @click="filter = f.id"
            >
              {{ t(f.label) }} <span class="bd-count">{{ counts[f.id] }}</span>
            </button>
          </div>
          <GroupFilter v-if="filterGroups.length > 1" v-model="groupFilter" :groups="filterGroups" :counts="groupCounts" />


          <div class="bd-flow" :title="flow.map((s) => `${label(s.name)}: ${s.n}`).join(', ')">
            <div class="bd-flow-bar" role="img" :aria-label="t('Tickets by state: %s', flow.map((s) => `${label(s.name)} ${s.n}`).join(', '))">
              <span v-for="s in flow" :key="s.id" class="bd-flow-seg" :class="`is-${s.tone}`" :style="{ flexGrow: s.n }"></span>
              <span v-if="!flow.length" class="bd-flow-seg is-none"></span>
            </div>
            <span class="bd-flow-total">{{ filtered.length === 1 ? t('1 ticket') : t('%s tickets', filtered.length) }}</span>
          </div>

          <button
            class="bd-sync"
            type="button"
            :disabled="!exportIds.length"
            :title="t('Export the tickets shown as a Word requirements document')"
            @click="exportOpen = true"
          >
            <WordIcon :size="14" />
            {{ t('Export') }}
          </button>
          <button class="bd-sync" type="button" :disabled="refreshing" :title="t('Refreshes on its own every %s seconds', REFRESH_MS / 1000)" @click="manualRefresh">
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" :class="{ 'is-spinning': refreshing }"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
            {{ t('Updated %s', syncLabel) }}
          </button>
        </div>

        <div class="bd-board">
          <section
            v-for="col in columns"
            :key="col.id"
            class="bd-lane"
            :class="[`is-${toneOf(col)}`, { 'is-target': dropTarget === col.id && draggingTicket && draggingTicket.state_id !== col.id, 'is-dragging': dragging }]"
            :aria-label="`${label(col.name)}, ${t('%s tickets', (byState[col.id] || []).length)}`"
            @dragover.prevent="dropTarget = col.id"
            @dragleave="onLaneLeave"
            @drop.prevent="onDrop($event, col)"
          >
            <header class="bd-lane-head">
              <h2>{{ label(col.name) }}</h2>
              <span class="bd-lane-count">{{ (byState[col.id] || []).length }}</span>
              <button
                v-if="!isClosed(col) && createGroups.length"
                type="button"
                class="bd-lane-add"
                :title="t('New ticket in %s', label(col.name))"
                :aria-label="t('New ticket in %s', label(col.name))"
                @click="openCreate(col.id)"
              >
                <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
              </button>
            </header>

            <div class="bd-lane-body">
              <TicketCard
                v-for="tk in visibleIn(col)"
                :key="tk.id"
                :ticket="tk"
                :customer="userName(tk.customer_id)"
                :owner="ownerOf(tk)"
                :group="groupNames[tk.group_id] || t('Group %s', tk.group_id)"
                :priority="priorities[tk.priority_id] || ''"
                :priority-color="priorityColors[tk.priority_id]"
                :checklist="progress[tk.id]"
                :done="isClosed(col)"
                :saving="saving.has(tk.id)"
                :locked="!canEdit(tk)"
                :just-moved="justMoved === tk.id"
                :selected="openId === tk.id"
                :class="{ 'is-dragging': dragging === tk.id }"
                @open="openTicket(tk.id)"
                @dragstart="onDragStart($event, tk)"
                @dragend="onDragEnd"
              />
              <p v-if="dropTarget === col.id && draggingTicket && draggingTicket.state_id !== col.id" class="bd-drop">
                {{ t('Move to %s', label(col.name)) }}
              </p>
              <p v-else-if="!(byState[col.id] || []).length" class="bd-lane-empty">{{ t('No tickets') }}</p>
              <p v-if="isClosed(col) && (byState[col.id] || []).length > CLOSED_LIMIT" class="bd-lane-empty">
                {{ t('%s older closed tickets not shown', byState[col.id].length - CLOSED_LIMIT) }}
              </p>
            </div>
          </section>
        </div>
      </template>
    </main>

    <!-- Pop-up ticket over the board -->
    <Transition name="tp-slide">
      <div v-if="status === 'ready' && openId" class="tp-layer">
        <div class="tp-scrim" @click="closeTicket"></div>
        <TicketPanel
          :key="openId"
          :ticket-id="openId"
          mode="drawer"
          :states="columns"
          :priorities="priorities"
          :group-names="groupNames"
          :move-group-ids="moveGroupIds"
          :access="access"
          :me-id="me?.id"
          @close="closeTicket"
          @merged="onMerged"
          @updated="onTicketUpdated"
          @progress="onProgress"
          @open="openTicket"
          @map="openMap"
          @login="status = 'login'"
        />
      </div>
    </Transition>

  </template>

  <!-- New ticket form (board and ticket page) -->
  <Transition name="tp-slide">
    <div v-if="status === 'ready' && createOpen && me" class="tp-layer">
      <div class="tp-scrim" @click="closeCreate"></div>
      <CreateTicket
        :me="me"
        :groups="createGroups"
        :states="columns"
        :priorities="priorities"
        :initial-state-id="createStateId"
        @close="closeCreate"
        @created="onCreated"
        @login="status = 'login'"
      />
    </div>
  </Transition>

  <ExportDialog
    v-if="status === 'ready' && exportOpen"
    :ids="exportIds"
    :state-names="stateNames"
    :group-names="groupNames"
    @close="exportOpen = false"
    @done="onExported"
    @login="exportOpen = false; status = 'login'"
  />
  <div v-if="toast" class="bd-toast" :class="{ 'is-error': toast.isError }" role="status">{{ toast.text }}</div>
</template>
