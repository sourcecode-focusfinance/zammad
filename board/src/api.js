// Thin client for Zammad's REST API.
//
// Auth: the board runs on the same site as Zammad, so the browser sends the
// agent's existing Zammad session cookie (from SSO or password login).
// Writes also need Zammad's CSRF token, which every response returns in the
// `CSRF-Token` header; we keep the latest one.

import { t } from './i18n.js'

export const ZAMMAD_URL = (import.meta.env.VITE_ZAMMAD_URL || '').replace(/\/$/, '')

let csrfToken = null

export class NotLoggedIn extends Error {}

async function request(method, path, body) {
  const headers = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (csrfToken && method !== 'GET') headers['X-CSRF-Token'] = csrfToken

  const res = await fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  const token = res.headers.get('CSRF-Token')
  if (token) csrfToken = token

  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`
    try {
      const data = await res.json()
      message = data.error_human || data.error || message
    } catch { /* not JSON */ }
    // Zammad answers 403 "Authentication required" (not 401) when there is no session.
    if (res.status === 401 || /authentication required/i.test(message)) {
      throw new NotLoggedIn('Not logged in to Zammad')
    }
    throw new Error(message)
  }
  return res.status === 204 ? null : res.json()
}

export const currentUser = () => request('GET', '/api/v1/users/me')
export const ticketStates = () => request('GET', '/api/v1/ticket_states?expand=true')
export const ticketPriorities = () => request('GET', '/api/v1/ticket_priorities')

export async function groups() {
  try {
    return await request('GET', '/api/v1/groups')
  } catch (e) {
    if (e instanceof NotLoggedIn) throw e
    return [] // agents without group read access: fall back to "Group #id"
  }
}

// The user's access per group, { groupId: ['read', 'overview', ...] }: what is set
// on the user plus what their active roles give. Zammad's /groups lists every group.
export async function groupAccess(user) {
  const roles = await request('GET', '/api/v1/roles?expand=true')
  const own = roles.filter((r) => r.active && (user.role_ids || []).includes(r.id))
  // Zammad ignores group access without the agent permission (it only names
  // a role's permissions to agents).
  if (!own.some((r) => (r.permissions || []).some((p) => p === 'ticket.agent' || p === 'ticket'))) return {}
  const access = {}
  for (const { group_ids } of [user, ...own]) {
    for (const [id, levels] of Object.entries(group_ids || {})) {
      access[id] = [...new Set([...(access[id] || []), ...[].concat(levels)])]
    }
  }
  return access
}
// "full" covers every level.
export const hasAccess = (access, groupId, ...levels) =>
  (access[groupId] || []).some((a) => a === 'full' || levels.includes(a))

// The board's tickets: Zammad's "Board" overview (migration/scripts/005), only that one.
// The other overviews are for Zammad's own pages. Zammad limits it to the user's access.
// Answers { tickets, users, organizations }.
export async function boardTickets() {
  const { assets = {}, index } = await request('GET', '/api/v1/ticket_overviews?view=board')
  // Zammad answers an empty index when the user has no such overview (missing, inactive, not their role).
  if (!index?.overview) throw new Error(t('the "Board" overview is missing or not available to your role'))
  return {
    overviewId: index.overview.id,
    tickets: (index.tickets || []).map((tk) => assets.Ticket?.[tk.id]).filter(Boolean),
    users: assets.User || {},
    organizations: assets.Organization || {},
  }
}

export const updateTicket = (id, changes) => request('PUT', `/api/v1/tickets/${id}`, changes)

// ----- new tickets (Zammad 7.2: TicketsController#create) ----------------------
// payload: { title, group_id, customer_id, owner_id?, state_id, priority_id,
//   pending_time?, shared_draft_id?, article?: { body, content_type, type: 'note', internal } }
// Answers the new ticket (with id and number).
export const createTicket = (payload) => request('POST', '/api/v1/tickets', payload)

// Checklist items for a new ticket. Zammad creates the checklist if the ticket has
// none (ChecklistItemsController#create_bulk). texts: ['Step one', 'Step two']
export const createChecklistItems = (ticketId, texts) =>
  request('POST', '/api/v1/checklist_items/create_bulk', {
    ticket_id: ticketId,
    items: texts.map((text) => ({ text, checked: false })),
  })

// ----- shared drafts for new tickets (TicketsSharedDraftStartsController) -----
// Drafts belong to a group; every agent with "create" access to that group sees
// them. Zammad deletes a draft when a ticket is created with its shared_draft_id.
// List answers { shared_draft_ids, assets: { TicketSharedDraftStart: { id: { id, name, group_id, updated_at, updated_by_id } } } }.
export async function sharedDrafts() {
  const data = await request('GET', '/api/v1/tickets/shared_drafts')
  const a = data?.assets || {}
  const key = Object.keys(a).find((k) => /SharedDraftStart/.test(k))
  const users = a.User || {}
  return Object.values(key ? a[key] : {}).map((d) => ({
    id: d.id,
    name: d.name || '',
    group_id: d.group_id,
    updated_at: d.updated_at,
    updated_by: users[d.updated_by_id] || null,
  }))
}
// Answers { shared_draft_id, shared_draft_content: { title, body, ... } }
export const sharedDraft = (id) => request('GET', `/api/v1/tickets/shared_drafts/${id}`)
// form_id: Zammad attaches files uploaded under this id; we upload none, any fresh id works.
const newFormId = () =>
  (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`)
export const createSharedDraft = ({ name, groupId, content }) =>
  request('POST', '/api/v1/tickets/shared_drafts', { name, group_id: groupId, form_id: newFormId(), content })
export const updateSharedDraft = (id, { name, groupId, content }) =>
  request('PUT', `/api/v1/tickets/shared_drafts/${id}`, { name, group_id: groupId, form_id: newFormId(), content })
export const deleteSharedDraft = (id) => request('DELETE', `/api/v1/tickets/shared_drafts/${id}`)

export const ticketUrl = (id) => `${ZAMMAD_URL}/desktop/tickets/${id}`
export const zammadHomeUrl = () => `${ZAMMAD_URL}/#dashboard`
export const zammadLogoUrl = () => `${ZAMMAD_URL}/assets/images/logo.svg`
// ----- sign-in -------------------------------------------------------------
// Sign-in goes through Zammad's own OAuth provider (/oauth/authorize): Zammad
// shows its login (password or SSO), asks the agent to authorize the board,
// then sends the browser back to the board with a full page load. We only use
// that round trip for the redirect; the board keeps using the session cookie.
// The OAuth app's client id is fixed: migration/scripts/003-board-oauth-app.rb
// gives the app this id on every Zammad. Set VITE_OAUTH_CLIENT_ID to '' to open
// Zammad's own login instead.

const OAUTH_CLIENT_ID = import.meta.env.VITE_OAUTH_CLIENT_ID ?? 'focus-board'
const RETURN_KEY = 'board.signin.'

export const canSignInHere = () => !!OAUTH_CLIENT_ID

export function signIn() {
  if (!OAUTH_CLIENT_ID) {
    window.open(`${ZAMMAD_URL}/desktop/login`, '_blank', 'noopener')
    return
  }
  // Remember where the agent was; `state` brings us back to it.
  const state = crypto.randomUUID()
  const { pathname, search, hash } = window.location
  sessionStorage.setItem(RETURN_KEY + state, pathname + search + hash)
  const q = new URLSearchParams({
    client_id: OAUTH_CLIENT_ID,
    // Back to the board's own page (/board; /board/ on the dev server): Zammad's
    // OAuth app must list it, see migration/scripts/003-board-oauth-app.rb.
    redirect_uri: window.location.origin + window.location.pathname,
    response_type: 'code',
    scope: 'full',
    state,
  })
  window.location.assign(`${ZAMMAD_URL}/oauth/authorize?${q}`)
}

// On return from Zammad: drop ?code=…&state=… and restore the page the agent
// was on. Returns Zammad's error code (e.g. "access_denied") if any.
export function finishSignIn() {
  const q = new URLSearchParams(window.location.search)
  const state = q.get('state')
  if (!state || !(q.has('code') || q.has('error'))) return null
  const back = sessionStorage.getItem(RETURN_KEY + state)
  sessionStorage.removeItem(RETURN_KEY + state)
  window.history.replaceState(null, '', back || window.location.pathname)
  return q.get('error')
}

// ----- ticket detail ------------------------------------------------------

// One ticket plus the users and organization it references.
export async function ticketFull(id) {
  const data = await request('GET', `/api/v1/tickets/${id}?full=true`)
  const a = data.assets || {}
  return {
    ticket: a.Ticket?.[id] || a.Ticket?.[String(id)],
    users: a.User || {},
    organizations: a.Organization || {},
  }
}

export const articles = (id) => request('GET', `/api/v1/ticket_articles/by_ticket/${id}?expand=true`)

export async function tags(id) {
  const data = await request('GET', `/api/v1/tags?object=Ticket&o_id=${id}`)
  return data.tags || []
}

// Adds a note (HTML, internal unless told otherwise), optionally with files, to the ticket's conversation.
// files: [{ filename, mimeType, data }] where data is base64 without the "data:" prefix.
// Zammad reads <a data-mention-user-id="…"> links in the body and subscribes (and notifies)
// those agents, and stores data: images as part of the note.
export const addNote = (ticketId, body, files = [], internal = true) =>
  request('POST', '/api/v1/ticket_articles', {
    ticket_id: ticketId,
    body,
    content_type: 'text/html',
    type: 'note',
    internal,
    attachments: files.map((f) => ({ filename: f.filename, data: f.data, 'mime-type': f.mimeType })),
  })

// Users matching a search. Agents carry group_ids like { "1": ["full"] }.
export const searchUsers = (query, limit = 100) =>
  request('GET', `/api/v1/users/search?query=${encodeURIComponent(query || '*')}&limit=${limit}`)

// Agents (users with group access), loaded once per page. Used for owners and @mentions.
let agentsCache = null
export function agents() {
  if (!agentsCache) {
    agentsCache = searchUsers('*', 500)
      // repeat-bot (migration 006) only creates repeated tickets: not someone to assign or mention
      .then((list) => list.filter((u) => u.group_ids && Object.keys(u.group_ids).length && u.login !== 'repeat-bot'))
      .catch(() => {
        agentsCache = null
        return []
      })
  }
  return agentsCache
}

// Tags
export const searchTags = (term) => request('GET', `/api/v1/tag_search?term=${encodeURIComponent(term)}`)
export const addTag = (ticketId, item) =>
  request('POST', '/api/v1/tags/add', { object: 'Ticket', o_id: ticketId, item })
export const removeTag = (ticketId, item) =>
  request('DELETE', '/api/v1/tags/remove', { object: 'Ticket', o_id: ticketId, item })

// History: { history: [...], assets: { User: {...} } }
export const history = (ticketId) => request('GET', `/api/v1/ticket_history/${ticketId}`)

// Ticket search (used to pick a merge target)
// expand: each ticket also carries `group`, `state`, `owner`… as names.
export const searchTickets = (query, limit = 8, { expand = false } = {}) =>
  request('GET', `/api/v1/tickets/search?query=${encodeURIComponent(query)}&limit=${limit}${expand ? '&expand=true' : ''}`)

// Latest tickets (most recently updated first), expanded like searchTickets(…, { expand: true }).
export const recentTickets = (limit = 12) =>
  request('GET', `/api/v1/tickets/search?query=*&sort_by=updated_at&order_by=desc&limit=${limit}&expand=true`)

// Merge: moves the source ticket's conversation into the target and marks the source as merged.
export const mergeTicket = (sourceId, targetNumber) =>
  request('PUT', `/api/v1/ticket_merge/${sourceId}/${encodeURIComponent(targetNumber)}`)

// ----- links between tickets (LinksController) --------------------------------
// Answers [{ type: 'parent' | 'child' | 'normal', ticket }] where `type` says what
// the OTHER ticket is to this one (Zammad's Link.list already flips the side).
export async function ticketLinks(ticketId) {
  const data = await request('GET', `/api/v1/links?link_object=Ticket&link_object_value=${ticketId}`)
  const found = data?.assets?.Ticket || {}
  return (data?.links || [])
    .filter((l) => l.link_object === 'Ticket')
    .map((l) => ({ type: l.link_type, ticket: found[l.link_object_value] || found[String(l.link_object_value)] }))
    .filter((l) => l.ticket)
}

// Links ticket `ticketId` to the ticket with number `otherNumber`, which becomes its
// `type` ('normal' | 'parent' | 'child'), as ticketLinks() reports it from `ticketId`.
// Zammad wants "change" access to `ticketId` and "read" access to the other one.
export const linkTicket = (type, otherNumber, ticketId) =>
  request('POST', '/api/v1/links/add', {
    link_type: type,
    link_object_source: 'Ticket',
    link_object_source_number: otherNumber,
    link_object_target: 'Ticket',
    link_object_target_value: ticketId,
  })

// Makes the ticket with number `parentNumber` the parent of ticket `childId`.
export const linkAsParent = (parentNumber, childId) => linkTicket('parent', parentNumber, childId)

// Removes a link as ticketLinks() lists it: `otherId` is `type` of `ticketId`.
// Zammad's Link.remove deletes it whichever way round it was stored.
export const unlinkTicket = (type, otherId, ticketId) =>
  request('DELETE', '/api/v1/links/remove', {
    link_type: type,
    link_object_source: 'Ticket',
    link_object_source_value: otherId,
    link_object_target: 'Ticket',
    link_object_target_value: ticketId,
  })

export const userProfileUrl = (userId) => `${ZAMMAD_URL}/#user/profile/${userId}`

export const attachmentUrl = (ticketId, articleId, attachmentId) =>
  `${ZAMMAD_URL}/api/v1/ticket_attachment/${ticketId}/${articleId}/${attachmentId}`

// Zammad serves PDFs as downloads (only images may be shown inline), so the
// board fetches the PDF itself and opens it in a new tab as a blob.
export const isPdf = (file) =>
  /pdf/i.test(file?.preferences?.['Content-Type'] || file?.preferences?.['Mime-Type'] || '') ||
  /\.pdf$/i.test(file?.filename || '')

export async function openPdf(ticketId, articleId, attachmentId) {
  // Relative path: same origin as the board (dev proxy or Zammad's nginx).
  const res = await fetch(`/api/v1/ticket_attachment/${ticketId}/${articleId}/${attachmentId}`, { credentials: 'same-origin' })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  const blob = new Blob([await res.arrayBuffer()], { type: 'application/pdf' })
  const blobUrl = URL.createObjectURL(blob)
  window.open(blobUrl, '_blank')
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000)
}

// Pending states need a time. Default: tomorrow 09:00 local time.
export function defaultPendingTime() {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(9, 0, 0, 0)
  return d.toISOString()
}

// Board links: drawer on the board, or the ticket as its own page.
export const boardTicketUrl = (id, page = false) => {
  const u = new URL(window.location.href)
  u.search = ''
  u.hash = ''
  u.searchParams.set('ticket', id)
  if (page) u.searchParams.set('view', 'page')
  return u.pathname + u.search
}
// The relation map (TicketMap): one ticket's links, or (no id) the whole board's.
export const boardMapUrl = (id = null) => {
  const u = new URL(window.location.href)
  u.search = ''
  u.hash = ''
  if (id) u.searchParams.set('ticket', id)
  u.searchParams.set('view', 'map')
  return u.pathname + u.search
}

// ----- checklists (Zammad 7.2: config/routes/checklist.rb) -------------------
// A ticket has at most one checklist (ticket.checklist_id). Items keep their
// order in checklist.sorted_item_ids (ids as strings). An item whose text holds
// a ticket reference such as "Ticket#31001" is linked to that ticket
// (item.ticket_id); its checked state then follows the linked ticket (closed =
// checked), so Zammad's own UI doesn't let agents check or edit it.

// The admin setting "checklist" can turn the feature off; the API then answers
// 403 "Not authorized". Read it from the session config once per page.
let checklistSetting = null
export function checklistEnabled() {
  if (!checklistSetting) {
    checklistSetting = request('GET', '/api/v1/signshow')
      .then((data) => data?.config?.checklist !== false)
      .catch((e) => {
        checklistSetting = null
        if (e instanceof NotLoggedIn) throw e
        return true // unknown: try, and let the checklist calls report errors
      })
  }
  return checklistSetting
}

// Turns a `{ id, assets }` answer (any `full=true` checklist or item call) into
// { id, name, items: [{ id, text, checked, ticket_id }], tickets: { id: ticket } }.
function parseChecklist(data, checklistId) {
  const a = data?.assets || {}
  const list = a.Checklist?.[checklistId] || a.Checklist?.[String(checklistId)]
  if (!list) return null
  if (list.ticket_inaccessible) throw new Error(t('You no longer have access to this checklist'))
  const all = Object.values(a.ChecklistItem || a['Checklist::Item'] || {}).filter(
    (i) => Number(i.checklist_id) === Number(list.id),
  )
  const order = (list.sorted_item_ids || []).map(String)
  const pos = (i) => {
    const p = order.indexOf(String(i.id))
    return p === -1 ? order.length + i.id : p
  }
  return {
    id: list.id,
    name: list.name || '',
    items: all
      .sort((x, y) => pos(x) - pos(y))
      .map((i) => ({ id: i.id, text: i.text || '', checked: !!i.checked, ticket_id: i.ticket_id || null })),
    tickets: a.Ticket || {},
  }
}

// One item out of a `{ id, assets }` item answer, plus the tickets it references.
function parseItem(data) {
  const a = data?.assets || {}
  const items = a.ChecklistItem || a['Checklist::Item'] || {}
  const i = items[data.id] || items[String(data.id)]
  if (!i) return null
  return {
    item: { id: i.id, text: i.text || '', checked: !!i.checked, ticket_id: i.ticket_id || null },
    tickets: a.Ticket || {},
  }
}

export async function checklist(id) {
  return parseChecklist(await request('GET', `/api/v1/checklists/${id}?full=true`), id)
}
// Empty checklist (no items, no name). Answers { id, assets }.
export async function createChecklist(ticketId) {
  const data = await request('POST', '/api/v1/checklists', { ticket_id: ticketId })
  return parseChecklist(data, data.id)
}
// changes: { name } to rename, { sorted_item_ids: ['3', '1', '2'] } to reorder.
export const updateChecklist = (id, changes) => request('PUT', `/api/v1/checklists/${id}`, changes)
export const deleteChecklist = (id) => request('DELETE', `/api/v1/checklists/${id}`)

export async function addChecklistItem(checklistId, text) {
  return parseItem(await request('POST', '/api/v1/checklist_items?full=true', { checklist_id: checklistId, text }))
}
// changes: { text } or { checked }
export async function updateChecklistItem(id, changes) {
  return parseItem(await request('PUT', `/api/v1/checklist_items/${id}?full=true`, changes))
}
export const deleteChecklistItem = (id) => request('DELETE', `/api/v1/checklist_items/${id}`)

// ----- checklist progress for many tickets at once ----------------------------
// GraphQL requests (one alias per ticket, 5 per request) instead of one REST call per card.
// GraphQL is Zammad's internal API, so if it refuses we fall back to REST.

async function graphql(query, variables = {}) {
  const data = await request('POST', '/graphql', { query, variables })
  const firstError = data?.errors?.[0]?.message || ''
  if (/authenticat/i.test(firstError) && !data?.data) throw new NotLoggedIn('Not logged in to Zammad')
  if (!data?.data) throw new Error(firstError || 'GraphQL request failed')
  return data.data // may be partial: tickets you can't read come back as null
}

// ----- tags of the board's tickets ---------------------------------------------
// The REST overview leaves tags out; GraphQL's ticketsByOverview has them, a page of
// 100 tickets per request. Tags are for agents only: a customer gets none.
// Answers { [ticketId]: ['tag', ...] }.
export async function boardTags(overviewId) {
  const out = {}
  let after = null
  for (let page = 0; page < 50; page++) {
    const d = await graphql(
      'query BoardTags($overviewId: ID!, $after: String) { ticketsByOverview(overviewId: $overviewId, first: 100, after: $after) { edges { node { internalId tags } } pageInfo { hasNextPage endCursor } } }',
      { overviewId: `gid://zammad/Overview/${Number(overviewId)}`, after },
    )
    const c = d.ticketsByOverview
    for (const e of c?.edges || []) if (e?.node) out[e.node.internalId] = e.node.tags || []
    if (!c?.pageInfo?.hasNextPage) break
    after = c.pageInfo.endCursor
  }
  return out
}

// ----- translations (Zammad's own catalogue; public, no session needed) ---------

// { cacheKey, translations: { source: target } }, or translations: null when
// the cacheKey we already hold is still valid.
export async function translations(locale, cacheKey = null) {
  const d = await graphql(
    'query BoardTranslations($locale: String!, $cacheKey: String) { translations(locale: $locale, cacheKey: $cacheKey) { isCacheStillValid cacheKey translations } }',
    { locale, cacheKey },
  )
  const t = d.translations
  return { cacheKey: t.cacheKey, translations: t.isCacheStillValid ? null : t.translations || {} }
}

// System language (Admin > Branding), used when the agent hasn't picked one.
export async function systemLocale() {
  const d = await graphql('query BoardLocaleDefault { applicationConfig { key value } }')
  return d.applicationConfig.find((c) => c.key === 'locale_default')?.value || null
}

// tickets: [{ id, checklist_id }] -> { [ticketId]: { done, total } }
// Zammad allows at most 5 aliases per GraphQL query, so ask in batches of 5
// (sent in parallel).
const GQL_MAX_ALIASES = 5
export async function checklistProgress(tickets) {
  const out = {}
  const withList = tickets.filter((t) => t.checklist_id)
  const chunks = []
  for (let i = 0; i < withList.length; i += GQL_MAX_ALIASES) chunks.push(withList.slice(i, i + GQL_MAX_ALIASES))
  await Promise.all(chunks.map(async (chunk) => {
    const query = `query BoardChecklistProgress {${chunk
      .map((t) => ` t${Number(t.id)}: ticketChecklist(ticketId: "gid://zammad/Ticket/${Number(t.id)}") { complete total }`)
      .join('')} }`
    try {
      const data = await graphql(query)
      for (const t of chunk) {
        const c = data[`t${t.id}`]
        if (c) out[t.id] = { done: c.complete, total: c.total }
      }
    } catch (e) {
      if (e instanceof NotLoggedIn) throw e
      await Promise.all(
        chunk.map(async (t) => {
          try {
            const c = await checklist(t.checklist_id)
            out[t.id] = { done: c.items.filter((it) => it.checked).length, total: c.items.length }
          } catch { /* skip this card */ }
        }),
      )
    }
  }))
  return out
}
