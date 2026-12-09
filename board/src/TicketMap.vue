<script setup>
// The board map (?view=map): every linked ticket of the board as cards on a
// canvas, parents with their children (one frame per status) and related
// tickets. A parent sends out one square line (rounded corners) that splits
// towards its children, like an org chart. Drag cards or frames to arrange them
// (kept in this browser), pull the handle on a card's edge onto another card to
// link the two, click a line to remove links. Tickets without links wait in the
// tray on the left: drag one onto the canvas, then connect it.
// &ticket=ID points at that ticket: the map centres on it and makes it blink.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import * as api from './api.js'
import SearchSelect from './SearchSelect.vue'
import { t, tName } from './i18n.js'
import { agentName } from './richText.js'
import { isHidden, isPending, laneRank, toneOf } from './states.js'

const props = defineProps({
  focusId: { type: Number, default: null }, // the ticket to point at
  board: { type: Array, default: () => [] }, // the board's tickets, for the tray
  states: { type: Array, default: () => [] },
  access: { type: Object, default: () => ({}) },
  meId: { type: Number, default: null },
})
const emit = defineEmits(['open', 'details', 'login', 'updated'])

const W = 212 // card size (world units)
const H = 70
const GAP_X = 44
const GAP_Y = 96
const PAD = 8 // status frame: inner padding,
const HEAD = 30 // its header,
const STACK = 8 // the gap between its cards,
const GW = W + PAD * 2 // and its width.
const STACK_LINKED = 34 // A frame whose cards link to each other opens up:
const LANE = 14 // lines between cards that aren't neighbours run down its right side,
const LANE_STEP = 8 // one lane each.
const TRUNK = 26 // a parent's single line runs this far before it splits
const stackOf = (g) => (g.intra.length ? STACK_LINKED : STACK)
const gHeight = (g) => HEAD + g.ids.length * H + (g.ids.length - 1) * stackOf(g) + PAD
const gWidth = (g) => GW + (g.lanes ? LANE + (g.lanes - 1) * LANE_STEP + PAD : 0)

// ----- what the map remembers (per ticket, in this browser) -----
const storeKey = 'board-map:all'
const saved = (() => {
  try { return JSON.parse(localStorage.getItem(storeKey)) || {} } catch { return {} }
})()
const pos = saved.pos || {} // ticket id or frame key -> [x, y]
const extra = ref(saved.extra || []) // ids placed from the tray
const gpos = reactive({}) // frame key -> { x, y }
function persist() {
  const p = {}
  for (const n of Object.values(nodes.value)) if (!groupOf.value[n.id]) p[n.id] = [Math.round(n.x), Math.round(n.y)]
  for (const key of Object.keys(groups.value)) if (gpos[key]) p[key] = [Math.round(gpos[key].x), Math.round(gpos[key].y)]
  Object.assign(pos, p)
  localStorage.setItem(storeKey, JSON.stringify({ pos: p, extra: extra.value }))
}

// ----- graph -----
const nodes = ref({}) // id -> { id, t, rank, order, x, y, placed } (x, y: when not in a frame)
const edges = ref({}) // key -> { key, from, to, type: 'child' | 'normal' } (child: from = parent)
const loading = ref(true)
const error = ref('')
const agents = ref([])
api.agents().then((a) => (agents.value = a))

let order = 0
function addNode(tk, rank) {
  if (!tk || nodes.value[tk.id]) return
  const p = pos[tk.id]
  nodes.value[tk.id] = { id: tk.id, t: tk, rank, order: order++, x: p?.[0] ?? 0, y: p?.[1] ?? 0, placed: !!p }
}
// `type` is what `other` is to `id`, as api.ticketLinks() says it.
function addEdge(id, other, type) {
  let e
  if (type === 'child') e = { key: `c:${id}:${other}`, from: id, to: other, type: 'child' }
  else if (type === 'parent') e = { key: `c:${other}:${id}`, from: other, to: id, type: 'child' }
  else {
    const [a, b] = id < other ? [id, other] : [other, id]
    e = { key: `n:${a}:${b}`, from: a, to: b, type: 'normal' }
  }
  edges.value[e.key] = e
}
const sameFrame = (e) => {
  const k = groupOf.value[e.from]
  return !!k && k === groupOf.value[e.to]
}
const between = (a, b) =>
  Object.values(edges.value).find((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a))
const liveEdges = computed(() => Object.values(edges.value).filter((e) => nodes.value[e.from] && nodes.value[e.to]))

// ----- status frames: a child sits in one frame, under its first parent on the map -----
const homeOf = computed(() => {
  const home = {}
  const list = liveEdges.value.filter((e) => e.type === 'child' && e.from !== e.to)
  list.sort((a, b) => nodes.value[a.from].order - nodes.value[b.from].order)
  for (const e of list) if (!(e.to in home)) home[e.to] = e.from
  return home
})
const stateOf = (tk) => props.states.find((s) => s.id === tk.state_id)
const groups = computed(() => {
  const map = {}
  for (const [cid, pid] of Object.entries(homeOf.value)) {
    const n = nodes.value[cid]
    const key = `g:${pid}:${n.t.state_id}`
    ;(map[key] ||= { key, parent: Number(pid), stateId: n.t.state_id, ids: [] }).ids.push(n.id)
  }
  // Links between cards of the same frame: linked cards sit next to each other.
  const keyOf = {}
  for (const g of Object.values(map)) for (const id of g.ids) keyOf[id] = g.key
  for (const g of Object.values(map)) {
    g.intra = liveEdges.value
      .filter((e) => keyOf[e.from] === g.key && keyOf[e.to] === g.key && e.from !== e.to)
      .map((e) => ({ ...e })) // copies: the lane is set below
    const byOrder = [...g.ids].sort((a, b) => nodes.value[a].order - nodes.value[b].order)
    const next = (id) => g.intra.filter((e) => e.from === id || e.to === id).map((e) => (e.from === id ? e.to : e.from))
    const seen = new Set()
    const ids = []
    const walk = (id) => {
      if (seen.has(id)) return
      seen.add(id)
      ids.push(id)
      for (const o of next(id).sort((a, b) => nodes.value[a].order - nodes.value[b].order)) walk(o)
    }
    for (const id of byOrder) walk(id)
    g.ids = ids
    // Links that skip a card take a lane on the right.
    let lane = 0
    for (const e of g.intra) e.lane = Math.abs(ids.indexOf(e.from) - ids.indexOf(e.to)) > 1 ? lane++ : null
    g.lanes = lane
  }
  return map
})
const groupOf = computed(() => {
  const by = {}
  for (const g of Object.values(groups.value)) for (const id of g.ids) by[id] = g.key
  return by
})
const groupList = computed(() => Object.values(groups.value))
const gAt = (key) => gpos[key] || { x: 0, y: 0 }
const groupRect = (g) => ({ ...gAt(g.key), w: gWidth(g), h: gHeight(g) })

// Where a card is (top-left), in a frame or on its own.
function place(id) {
  const key = groupOf.value[id]
  if (key) {
    const g = groups.value[key]
    const p = gAt(key)
    return { x: p.x + PAD, y: p.y + HEAD + g.ids.indexOf(id) * (H + stackOf(g)) }
  }
  const n = nodes.value[id]
  return { x: n.x, y: n.y }
}
const cardRect = (id) => ({ ...place(id), w: W, h: H })

const findBoard = (id) => props.board.find((x) => x.id === id)
let loadSeq = 0
// ----- board mode: the links of every ticket on the board -----
// One request per ticket (Zammad has no bulk call), six at a time, with a
// progress line. The answers are kept for this browser session: the map opens
// at once from them and reads the links again in the background.
const CACHE_KEY = 'board-map-links'
const progress = ref(null) // { done, total } while reading
const slim = (tk) => ({
  id: tk.id, number: tk.number, title: tk.title, state_id: tk.state_id,
  owner_id: tk.owner_id, group_id: tk.group_id, updated_at: tk.updated_at,
})
function readCache() {
  try {
    const c = JSON.parse(sessionStorage.getItem(CACHE_KEY))
    return c?.links ? new Map(c.links) : null
  } catch { return null }
}
function writeCache(links) {
  try {
    const list = [...links].map(([id, ls]) => [id, ls.map((l) => ({ type: l.type, ticket: slim(l.ticket) }))])
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), links: list }))
  } catch { /* full: the next visit reads again */ }
}
async function pool(items, size, fn) {
  let next = 0
  const worker = async () => { while (next < items.length) await fn(items[next++]) }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker))
}
async function readAllLinks(mine) {
  const ids = props.board.map((tk) => tk.id)
  const links = new Map()
  progress.value = { done: 0, total: ids.length }
  await pool(ids, 6, async (id) => {
    if (mine !== loadSeq) return
    try {
      links.set(id, await api.ticketLinks(id))
    } catch (e) {
      if (e instanceof api.NotLoggedIn) throw e
      links.set(id, []) // one failed ticket shouldn't stop the map
    }
    if (mine === loadSeq) progress.value = { done: progress.value.done + 1, total: ids.length }
  })
  return links
}
// Builds the map from the links: linked tickets only (the rest stays in the tray).
async function buildBoard(links, mine) {
  if (Object.keys(nodes.value).length) persist()
  nodes.value = {}
  edges.value = {}
  order = 0
  for (const tk of props.board) {
    const ls = links.get(tk.id) || []
    if (!ls.length) continue
    addNode(tk, 0)
    for (const l of ls) {
      addNode(findBoard(l.ticket.id) || l.ticket, 0)
      addEdge(tk.id, l.ticket.id, l.type)
    }
  }
  const extras = extra.value.filter((id) => !nodes.value[id]).map(findBoard).filter(Boolean)
  for (const tk of extras) addNode(tk, 0)
  extra.value = extra.value.filter((id) => nodes.value[id])
  for (const tk of extras) for (const l of links.get(tk.id) || []) if (nodes.value[l.ticket.id]) addEdge(tk.id, l.ticket.id, l.type)
  if (mine !== loadSeq) return
  assignRanks()
  for (const g of groupList.value) if (!gpos[g.key] && pos[g.key]) gpos[g.key] = { x: pos[g.key][0], y: pos[g.key][1] }
  const free = freeNodes()
  // Nothing (or little) remembered: lay it all out; otherwise only the new ones.
  layout(free.filter((n) => n.placed).length < free.length / 2 && !Object.keys(gpos).length)
}
async function load() {
  const mine = ++loadSeq
  error.value = ''
  const cached = readCache()
  try {
    if (cached) {
      await buildBoard(cached, mine)
      loading.value = false
      await nextTick()
      if (!locate(props.focusId)) fit()
    } else {
      loading.value = true
    }
    const links = await readAllLinks(mine)
    if (mine !== loadSeq) return
    writeCache(links)
    const first = loading.value
    await buildBoard(links, mine)
    loading.value = false
    if (first) { await nextTick(); if (!locate(props.focusId)) fit() }
  } catch (e) {
    if (mine !== loadSeq) return
    loading.value = false
    if (e instanceof api.NotLoggedIn) emit('login')
    else error.value = e.message
  } finally {
    if (mine === loadSeq) progress.value = null
  }
}
// Generations per cluster of linked tickets: a parent one row above its children.
// Answers the clusters, biggest first.
function assignRanks() {
  const adj = {}
  for (const e of liveEdges.value) {
    const d = e.type === 'child' ? 1 : 0
    ;(adj[e.from] ||= []).push([e.to, d])
    ;(adj[e.to] ||= []).push([e.from, -d])
  }
  const hasParent = (id) => liveEdges.value.some((e) => e.type === 'child' && e.to === id)
  const start = Object.values(nodes.value).sort((a, b) => hasParent(a.id) - hasParent(b.id) || a.order - b.order)
  const seen = new Set()
  const clusters = []
  for (const root of start) {
    if (seen.has(root.id)) continue
    const ids = [root.id]
    seen.add(root.id)
    root.rank = 0
    for (let i = 0; i < ids.length; i++) {
      for (const [other, d] of adj[ids[i]] || []) {
        if (seen.has(other)) continue
        seen.add(other)
        nodes.value[other].rank = nodes.value[ids[i]].rank + d
        ids.push(other)
      }
    }
    clusters.push(ids)
  }
  return clusters.sort((a, b) => b.length - a.length)
}

// Links of loose cards, but only the ones to cards already on the map.
async function linkLooseOnes(ids) {
  const found = await Promise.all(ids.map((id) => api.ticketLinks(id).then((ls) => [id, ls]).catch(() => [id, []])))
  for (const [id, links] of found) {
    for (const l of links) if (nodes.value[l.ticket.id]) addEdge(id, l.ticket.id, l.type)
  }
}

// ----- layout -----
// Units are free cards and frames. Rows by generation: parents above, the
// ticket's row, children below; frames under their parent, by status order.
const freeNodes = () => Object.values(nodes.value).filter((n) => !groupOf.value[n.id])
const groupRank = (g) => {
  const r = nodes.value[g.parent]?.rank
  return r === null || r === undefined ? null : r + 1
}
const stateRank = (g) => {
  const s = props.states.find((x) => x.id === g.stateId)
  return s ? laneRank(s) : 99
}

const nodeUnit = (n) => ({ kind: 'node', n, rank: n.rank, w: W, h: H })
const groupUnit = (g) => ({ kind: 'group', g, rank: groupRank(g), w: gWidth(g), h: gHeight(g) })
const unitBox = (u) => (u.kind === 'node' ? cardRect(u.n.id) : groupRect(u.g))
function shift(units, dx, dy) {
  for (const u of units) {
    if (u.kind === 'node') { u.n.x += dx; u.n.y += dy }
    else gpos[u.g.key] = { x: gpos[u.g.key].x + dx, y: gpos[u.g.key].y + dy }
  }
}

function layout(all = false) {
  if (all) {
    // Each cluster laid out on its own, then the clusters packed in rows.
    const clusters = assignRanks()
    const clusterOf = {}
    clusters.forEach((ids, i) => ids.forEach((id) => (clusterOf[id] = i)))
    const sets = clusters.map(() => [])
    for (const n of freeNodes()) sets[clusterOf[n.id]].push(nodeUnit(n))
    for (const g of groupList.value) sets[clusterOf[g.parent]].push(groupUnit(g))
    const blocks = sets.filter((u) => u.length).map((units) => {
      layoutRows(units)
      const b = units.map(unitBox)
      const minX = Math.min(...b.map((r) => r.x)), minY = Math.min(...b.map((r) => r.y))
      return { units, minX, minY, w: Math.max(...b.map((r) => r.x + r.w)) - minX, h: Math.max(...b.map((r) => r.y + r.h)) - minY }
    })
    const area = blocks.reduce((s, b) => s + (b.w + 140) * (b.h + 140), 0)
    const maxW = Math.max(2400, Math.sqrt(area) * 1.6)
    let x = 0, y = 0, rowH = 0
    for (const b of blocks) {
      if (x > 0 && x + b.w > maxW) { x = 0; y += rowH + 140; rowH = 0 }
      shift(b.units, x - b.minX, y - b.minY)
      x += b.w + 140
      rowH = Math.max(rowH, b.h)
    }
    return
  }
  layoutNew()
}
// Rows by generation, centred on x = 0.
function layoutRows(units) {
    const rows = new Map()
    for (const u of units) {
      const r = u.rank ?? Infinity
      if (!rows.has(r)) rows.set(r, [])
      rows.get(r).push(u)
    }
    const ranks = [...rows.keys()].sort((a, b) => a - b)
    // y of each row: rank 0 (or the nearest) at 0, the others stacked by height.
    const anchor = ranks.reduce((best, r) => (Math.abs(r) < Math.abs(best) ? r : best), ranks[0])
    const heightOf = (r) => Math.max(...rows.get(r).map((u) => u.h))
    const ys = new Map([[anchor, 0]])
    const ai = ranks.indexOf(anchor)
    for (let i = ai + 1; i < ranks.length; i++) ys.set(ranks[i], ys.get(ranks[i - 1]) + heightOf(ranks[i - 1]) + GAP_Y)
    for (let i = ai - 1; i >= 0; i--) ys.set(ranks[i], ys.get(ranks[i + 1]) - GAP_Y - heightOf(ranks[i]))
    // x, top row first, so frames can line up under their (already placed) parent.
    for (const r of ranks) {
      const row = rows.get(r)
      const free = row.filter((u) => u.kind === 'node').sort((a, b) => a.n.order - b.n.order)
      const frames = row.filter((u) => u.kind === 'group').sort((a, b) => {
        const pa = place(a.g.parent).x, pb = place(b.g.parent).x
        return pa - pb || stateRank(a.g) - stateRank(b.g)
      })
      const list = [...free, ...frames]
      const width = list.reduce((s, u) => s + u.w, 0) + GAP_X * (list.length - 1)
      let x = -width / 2
      for (const u of list) {
        if (u.kind === 'node') Object.assign(u.n, { x, y: ys.get(r), placed: true })
        else gpos[u.g.key] = { x, y: ys.get(r) }
        x += u.w + GAP_X
      }
    }
}
function layoutNew() {
  // Only what has no place yet. Frames: under their parent, right of its other frames.
  for (let pass = 0; pass < 4; pass++) {
    for (const g of groupList.value.filter((x) => !gpos[x.key]).sort((a, b) => stateRank(a) - stateRank(b))) {
      if (groupOf.value[g.parent] && !gpos[groupOf.value[g.parent]] && pass < 3) continue // parent not placed yet
      const p = place(g.parent)
      const siblings = groupList.value.filter((x) => x.parent === g.parent && x.key !== g.key && gpos[x.key])
      const x = siblings.length ? Math.max(...siblings.map((s) => gpos[s.key].x + gWidth(s))) + GAP_X / 2 : p.x + W / 2 - GW / 2
      gpos[g.key] = { x, y: p.y + H + GAP_Y * 0.8 }
    }
  }
  const fresh = freeNodes().filter((n) => !n.placed)
  const rows = new Map()
  for (const n of fresh) {
    const r = n.rank ?? Infinity
    if (!rows.has(r)) rows.set(r, [])
    rows.get(r).push(n)
  }
  const boxes = [...freeNodes().filter((n) => n.placed).map((n) => cardRect(n.id)), ...groupList.value.map(groupRect)]
  const bottom = boxes.length ? Math.max(...boxes.map((b) => b.y + b.h)) : 0
  for (const [r, row] of rows) {
    row.sort((a, b) => a.order - b.order)
    const same = freeNodes().find((n) => n.placed && n.rank === r)
    const y = r === Infinity ? bottom + GAP_Y : same ? same.y : r * (H + GAP_Y)
    const taken = boxes.filter((b) => b.y < y + H && b.y + b.h > y)
    let x = (-(row.length - 1) / 2) * (W + GAP_X)
    if (taken.length) x = Math.max(x, Math.max(...taken.map((b) => b.x + b.w)) + GAP_X)
    for (const n of row) {
      Object.assign(n, { x, y, placed: true })
      x += W + GAP_X
    }
  }
}
function rearrange() {
  layout(true)
  persist()
  fit()
}
// After links change: place new frames and cards, keep the rest where it is.
function settle(before = {}) {
  for (const [id, p] of Object.entries(before)) {
    const n = nodes.value[id]
    if (n && !groupOf.value[id]) Object.assign(n, { x: p.x, y: p.y, placed: true }) // left its frame: stay put
  }
  layout()
  persist()
}
const placesNow = () => Object.fromEntries(Object.keys(nodes.value).map((id) => [id, place(Number(id))]))

// Cards with at least one link; the others (just placed from the tray) are faded.
const connected = computed(() => new Set(liveEdges.value.flatMap((e) => [e.from, e.to])))
// Hovering or selecting a card: its own lines and neighbours stay lit.
const hot = ref(null)
const selection = ref(new Set()) // selected card ids
const single = computed(() => (selection.value.size === 1 ? [...selection.value][0] : null))
const selectOnly = (...ids) => (selection.value = new Set(ids))
function toggleSel(id) {
  const next = new Set(selection.value)
  next.has(id) ? next.delete(id) : next.add(id)
  selection.value = next
}
const lit = computed(() => {
  const id = hot.value ?? single.value
  if (id === null) return null
  const set = new Set([id])
  for (const e of liveEdges.value) {
    if (e.from === id) set.add(e.to)
    if (e.to === id) set.add(e.from)
  }
  return set
})

// ----- drawing -----
// Square lines with rounded corners, through the given points.
const R = 10
function roundPath(pts) {
  const p = []
  for (const q of pts) {
    const last = p[p.length - 1]
    if (last && Math.abs(last.x - q.x) < 0.5 && Math.abs(last.y - q.y) < 0.5) continue
    const prev = p[p.length - 2]
    if (prev && ((Math.abs(prev.x - last.x) < 0.5 && Math.abs(last.x - q.x) < 0.5) || (Math.abs(prev.y - last.y) < 0.5 && Math.abs(last.y - q.y) < 0.5))) p.pop()
    p.push(q)
  }
  let d = `M${p[0].x} ${p[0].y}`
  for (let i = 1; i < p.length - 1; i++) {
    const a = p[i - 1], b = p[i], c = p[i + 1]
    const l1 = Math.hypot(b.x - a.x, b.y - a.y), l2 = Math.hypot(c.x - b.x, c.y - b.y)
    const r = Math.min(R, i === 1 ? l1 : l1 / 2, i === p.length - 2 ? l2 : l2 / 2)
    const u1 = { x: (b.x - a.x) / l1, y: (b.y - a.y) / l1 }, u2 = { x: (c.x - b.x) / l2, y: (c.y - b.y) / l2 }
    d += `L${b.x - u1.x * r} ${b.y - u1.y * r}Q${b.x} ${b.y} ${b.x + u2.x * r} ${b.y + u2.y * r}`
  }
  const z = p[p.length - 1]
  return `${d}L${z.x} ${z.y}`
}
// Card to card (related, and the line being drawn): out of the nearest sides, one elbow.
function elbow(a, b) {
  const acx = a.x + W / 2, acy = a.y + H / 2
  const bcx = b.x + W / 2, bcy = b.y + H / 2
  if (Math.abs(bcy - acy) > H + 8) {
    const down = bcy > acy
    const sy = down ? a.y + H : a.y, ey = down ? b.y : b.y + H
    const my = (sy + ey) / 2
    return roundPath([{ x: acx, y: sy }, { x: acx, y: my }, { x: bcx, y: my }, { x: bcx, y: ey }])
  }
  const right = bcx > acx
  const sx = right ? a.x + W : a.x, ex = right ? b.x : b.x + W
  const mx = (sx + ex) / 2
  return roundPath([{ x: sx, y: acy }, { x: mx, y: acy }, { x: mx, y: bcy }, { x: ex, y: bcy }])
}
const anchorY = (r) => r.y + (r.h === H ? H / 2 : HEAD / 2) // a card's middle, a frame's header

// One bundle per parent, like an org chart: a short trunk down to a crossbar,
// then a drop into each frame (or each child sitting elsewhere). A parent that
// sits in a frame opens to the side instead, like "[".
const bundles = computed(() => {
  const by = {}
  for (const e of liveEdges.value) if (e.type === 'child' && !sameFrame(e)) (by[e.from] ||= []).push(e)
  return Object.entries(by).map(([pid, list]) => {
    const parent = Number(pid)
    const targets = {}
    for (const e of list) {
      const key = homeOf.value[e.to] === parent ? groupOf.value[e.to] : `n:${e.to}`
      const tg = (targets[key] ||= { key, keys: [], ids: [], rect: key.startsWith('g:') ? groupRect(groups.value[key]) : cardRect(e.to) })
      tg.keys.push(e.key)
      tg.ids.push(e.to)
    }
    const rects = Object.values(targets).map((tg) => tg.rect)
    const p = place(parent)
    const down = !groupOf.value[parent]
    let o, j, start, branch
    if (down) {
      o = { x: p.x + W / 2, y: p.y + H }
      const below = rects.filter((r) => r.y > o.y + 20).map((r) => r.y)
      const busY = o.y + (below.length ? Math.min(44, Math.max(16, (Math.min(...below) - o.y) / 2)) : TRUNK)
      j = { x: o.x, y: busY }
      start = { x: o.x, y: busY - R }
      branch = (r) => {
        const tx = r.x + r.w / 2
        if (r.y >= busY + 10) return [start, j, { x: tx, y: busY }, { x: tx, y: r.y }]
        const left = tx >= o.x // come in from its left side
        const gx = left ? r.x - 18 : r.x + r.w + 18
        const ty = anchorY(r)
        return [start, j, { x: gx, y: busY }, { x: gx, y: ty }, { x: left ? r.x : r.x + r.w, y: ty }]
      }
    } else {
      o = { x: p.x + W, y: p.y + H / 2 }
      const right = rects.filter((r) => r.x > o.x + 20).map((r) => r.x)
      const busX = o.x + (right.length ? Math.min(44, Math.max(16, (Math.min(...right) - o.x) / 2)) : TRUNK)
      j = { x: busX, y: o.y }
      start = { x: busX - R, y: o.y }
      branch = (r) => {
        const ty = anchorY(r)
        if (r.x >= busX + 10) return [start, j, { x: busX, y: ty }, { x: r.x, y: ty }]
        const tx = r.x + r.w / 2
        const under = r.y > o.y
        const gy = under ? r.y - 18 : r.y + r.h + 18
        return [start, j, { x: busX, y: gy }, { x: tx, y: gy }, { x: tx, y: under ? r.y : r.y + r.h }]
      }
    }
    const trunkLen = Math.hypot(start.x - o.x, start.y - o.y)
    const mx = (o.x + start.x) / 2, my = (o.y + start.y) / 2
    return {
      parent,
      keys: list.map((e) => e.key),
      ids: list.map((e) => e.to),
      trunk: `M${o.x} ${o.y}L${start.x} ${start.y}`,
      chev: trunkLen < 14 ? '' : down ? `M${mx - 4} ${my - 2}l4 4 4-4` : `M${mx - 2} ${my - 4}l4 4-4 4`,
      branches: Object.values(targets).map((tg) => ({ ...tg, d: roundPath(branch(tg.rect)) })),
    }
  })
})
const related = computed(() =>
  liveEdges.value.filter((e) => e.type === 'normal' && !sameFrame(e)).map((e) => ({ ...e, d: elbow(place(e.from), place(e.to)) })),
)
// Lines inside a frame: neighbours get a short straight line in the gap,
// the others a "]" down the frame's right side.
const intraLines = computed(() =>
  groupList.value.flatMap((g) =>
    g.intra.map((e) => {
      const a = place(e.from), b = place(e.to)
      const [top, bottom] = a.y < b.y ? [a, b] : [b, a]
      let d
      if (e.lane === null) {
        d = `M${top.x + W / 2} ${top.y + H}L${bottom.x + W / 2} ${bottom.y}`
      } else {
        const lx = top.x + W + PAD + LANE / 2 + e.lane * LANE_STEP
        d = roundPath([{ x: a.x + W, y: a.y + H / 2 }, { x: lx, y: a.y + H / 2 }, { x: lx, y: b.y + H / 2 }, { x: b.x + W, y: b.y + H / 2 }])
      }
      // parent → child: a small chevron halfway, pointing at the child
      let chev = ''
      if (e.type === 'child' && e.lane === null) {
        const mx = top.x + W / 2, my = (top.y + H + bottom.y) / 2
        chev = b.y > a.y ? `M${mx - 4} ${my - 2}l4 4 4-4` : `M${mx - 4} ${my + 2}l4-4 4 4`
      }
      return { ...e, d, chev }
    }),
  ),
)
const nodeList = computed(() => Object.values(nodes.value))
const dimLine = (parent, ids) => !!lit.value && !(lit.value.has(parent) && ids.some((id) => lit.value.has(id)))
const pickedLine = (keys) => menu.value?.kind === 'edges' && keys.join() === menu.value.keys.join()

const ownerOf = (tk) => {
  const u = tk.owner_id && tk.owner_id !== 1 ? agents.value.find((a) => a.id === tk.owner_id) : null
  return u ? agentName(u) : ''
}
const canChange = (tk) => api.hasAccess(props.access, tk.group_id, 'change')

// ----- the tray: other tickets of the board -----
const trayQuery = ref('')
const trayInput = ref(null)
const inTray = computed(() => props.board.filter((tk) => !nodes.value[tk.id]))
// Every word must match the title, the number or the state.
const tray = computed(() => {
  const words = trayQuery.value.trim().toLowerCase().split(/\s+/).filter(Boolean).map((w) => w.replace(/^#/, ''))
  return inTray.value
    .filter((tk) => {
      if (!words.length) return true
      const text = `${tk.title} ${tk.number} ${tName(stateOf(tk)?.name || '')}`.toLowerCase()
      return words.every((w) => text.includes(w))
    })
    .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))
})
const trayOpen = ref(localStorage.getItem('board-map-tray') !== 'closed')
watch(trayOpen, (open) => localStorage.setItem('board-map-tray', open ? 'open' : 'closed'))
function onTrayDragStart(e, tk) {
  e.dataTransfer.effectAllowed = 'copy'
  e.dataTransfer.setData('application/x-board-ticket', String(tk.id))
  e.dataTransfer.setData('text/plain', `#${tk.number}`)
}
const dropping = ref(false)
function onCanvasDragOver(e) {
  if (!e.dataTransfer.types.includes('application/x-board-ticket')) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'copy'
  dropping.value = true
}
async function onCanvasDrop(e) {
  dropping.value = false
  const id = Number(e.dataTransfer.getData('application/x-board-ticket'))
  const tk = findBoard(id)
  if (!tk || nodes.value[id]) return
  e.preventDefault()
  const w = toWorld(e.clientX, e.clientY)
  addNode(tk, null)
  Object.assign(nodes.value[id], { x: w.x - W / 2, y: w.y - H / 2, placed: true })
  extra.value = [...extra.value, id]
  selectOnly(id)
  const before = placesNow()
  await linkLooseOnes([id])
  settle(before)
}
function takeOff(id) {
  delete nodes.value[id]
  for (const k of Object.keys(edges.value)) {
    const e = edges.value[k]
    if (e.from === id || e.to === id) delete edges.value[k]
  }
  extra.value = extra.value.filter((x) => x !== id)
  if (selection.value.has(id)) toggleSel(id)
  hot.value = null
  persist()
}
// A placed ticket that is no longer linked to anything can go back to the tray.
const canTakeOff = (n) => !liveEdges.value.some((e) => e.from === n.id || e.to === n.id)

// ----- view: pan and zoom -----
const vp = ref(null)
const view = reactive({ x: 0, y: 0, k: 1 })
function toWorld(cx, cy) {
  const r = vp.value.getBoundingClientRect()
  return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k }
}
function fit() {
  const el = vp.value
  const boxes = [...freeNodes().map((n) => cardRect(n.id)), ...groupList.value.map(groupRect)]
  if (!el || !boxes.length) return
  const minX = Math.min(...boxes.map((b) => b.x)), maxX = Math.max(...boxes.map((b) => b.x + b.w))
  const minY = Math.min(...boxes.map((b) => b.y)), maxY = Math.max(...boxes.map((b) => b.y + b.h))
  const r = el.getBoundingClientRect()
  const k = Math.max(0.3, Math.min(1, (r.width - 96) / (maxX - minX), (r.height - 160) / (maxY - minY)))
  view.k = k
  view.x = r.width / 2 - ((minX + maxX) / 2) * k
  view.y = r.height / 2 - ((minY + maxY) / 2) * k
}
function zoomAt(factor, cx, cy) {
  const r = vp.value.getBoundingClientRect()
  const px = cx ?? r.left + r.width / 2, py = cy ?? r.top + r.height / 2
  const w = toWorld(px, py)
  view.k = Math.min(2, Math.max(0.25, view.k * factor))
  view.x = px - r.left - w.x * view.k
  view.y = py - r.top - w.y * view.k
}
function onWheel(e) {
  e.preventDefault()
  if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY)
  else { view.x -= e.deltaX; view.y -= e.deltaY }
}

// ----- pointing at a ticket (&ticket=ID): centre on it, select it, blink -----
const pointed = ref(null)
const gliding = ref(false)
let pointTimer, glideTimer
function locate(id) {
  if (!id || !vp.value) return false
  if (!nodes.value[id]) {
    const tk = findBoard(id)
    if (!tk) {
      say(t("This ticket isn't on the board, so it isn't on the map"), true)
      return false
    }
    // No links yet: put it to the right of everything, ready to be connected.
    const boxes = [...freeNodes().map((n) => cardRect(n.id)), ...groupList.value.map(groupRect)]
    addNode(tk, null)
    Object.assign(nodes.value[id], {
      x: boxes.length ? Math.max(...boxes.map((b) => b.x + b.w)) + 120 : 0,
      y: boxes.length ? Math.min(...boxes.map((b) => b.y)) : 0,
      placed: true,
    })
    extra.value = [...extra.value, id]
    persist()
    say(t('#%s has no links yet: it is on the map now, ready to connect', tk.number))
  }
  const r = cardRect(id)
  const box = vp.value.getBoundingClientRect()
  const k = Math.max(view.k, 0.9)
  gliding.value = true
  clearTimeout(glideTimer)
  glideTimer = setTimeout(() => (gliding.value = false), 500)
  view.k = k
  view.x = box.width / 2 - (r.x + W / 2) * k
  view.y = box.height / 2 - (r.y + H / 2) * k
  selectOnly(id)
  pointed.value = null
  nextTick(() => {
    pointed.value = id
    clearTimeout(pointTimer)
    pointTimer = setTimeout(() => (pointed.value = null), 2600)
  })
  return true
}
watch(() => props.focusId, (id) => { if (id && !loading.value) locate(id) })

// ----- pointer: move cards and frames, pan, select, draw a new link -----
// Click a card: select it. Shift, ⌘ or Ctrl + click: add or remove it.
// Shift + drag on the canvas: select with a box. Dragging a selected card moves
// the whole selection (cards in a frame move their frame).
const drag = ref(null) // { kind: 'pan' | 'move' | 'box' | 'link', … }
const menu = ref(null) // { kind: 'relate' | 'edges', x, y, … } (screen, inside the canvas)
// What moves when these cards move: their frames, and the free cards themselves.
function moversFor(ids, extraKeys = []) {
  const keys = new Set(extraKeys)
  const free = []
  for (const id of ids) {
    const key = groupOf.value[id]
    if (key) keys.add(key)
    else if (nodes.value[id]) free.push(id)
  }
  return {
    frames: [...keys].map((key) => ({ key, x: gAt(key).x, y: gAt(key).y })),
    cards: free.map((id) => ({ id, x: nodes.value[id].x, y: nodes.value[id].y })),
  }
}
function onPointerDown(e) {
  if (e.button !== 0) return
  const port = e.target.closest('.mp-port')
  const card = e.target.closest('.mp-node')
  const frame = e.target.closest('.mp-group')
  const line = e.target.closest('[data-keys]')
  if (!e.target.closest('.mp-menu')) menu.value = null
  if (e.target.closest('.mp-menu, .mp-tools, a, button:not(.mp-port)')) return
  if (line) {
    const r = vp.value.getBoundingClientRect()
    menu.value = { kind: 'edges', keys: line.dataset.keys.split(','), x: e.clientX - r.left, y: e.clientY - r.top }
    return
  }
  vp.value.setPointerCapture(e.pointerId)
  const w = toWorld(e.clientX, e.clientY)
  const add = e.shiftKey || e.metaKey || e.ctrlKey
  if (port) {
    const id = Number(port.dataset.id)
    drag.value = { kind: 'link', from: id, x: w.x, y: w.y, over: null }
    return
  }
  const base = { sx: e.clientX, sy: e.clientY, wx: w.x, wy: w.y, moved: false }
  if (card) {
    const id = Number(card.dataset.id)
    const ids = selection.value.has(id) ? [...selection.value] : add ? [...selection.value, id] : [id]
    drag.value = { kind: 'move', id, add, ...base, ...moversFor(ids) }
  } else if (frame) {
    const g = groups.value[frame.dataset.key]
    const ids = g?.ids.some((id) => selection.value.has(id)) ? [...selection.value] : []
    drag.value = { kind: 'move', id: null, add, ...base, ...moversFor(ids, [frame.dataset.key]) }
  } else if (e.shiftKey) {
    drag.value = { kind: 'box', ...base, x1: w.x, y1: w.y, before: new Set(selection.value) }
  } else {
    drag.value = { kind: 'pan', ...base, vx: view.x, vy: view.y }
  }
}
function cardUnder(cx, cy) {
  const el = document.elementFromPoint(cx, cy)?.closest('.mp-node')
  return el ? Number(el.dataset.id) : null
}
const boxRect = computed(() => {
  const d = drag.value
  if (d?.kind !== 'box') return null
  return { x: Math.min(d.wx, d.x1), y: Math.min(d.wy, d.y1), w: Math.abs(d.x1 - d.wx), h: Math.abs(d.y1 - d.wy) }
})
function onPointerMove(e) {
  const d = drag.value
  if (!d) return
  if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4 && d.kind !== 'link') return
  d.moved = true
  if (d.kind === 'pan') {
    view.x = d.vx + e.clientX - d.sx
    view.y = d.vy + e.clientY - d.sy
    return
  }
  const w = toWorld(e.clientX, e.clientY)
  if (d.kind === 'link') {
    d.x = w.x
    d.y = w.y
    const over = cardUnder(e.clientX, e.clientY)
    d.over = over !== d.from ? over : null
  } else if (d.kind === 'box') {
    d.x1 = w.x
    d.y1 = w.y
    const b = boxRect.value
    const next = new Set(d.before)
    for (const n of nodeList.value) {
      const r = cardRect(n.id)
      if (r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y) next.add(n.id)
    }
    selection.value = next
  } else if (d.kind === 'move') {
    const dx = w.x - d.wx, dy = w.y - d.wy
    for (const f of d.frames) gpos[f.key] = { x: f.x + dx, y: f.y + dy }
    for (const c of d.cards) Object.assign(nodes.value[c.id], { x: c.x + dx, y: c.y + dy })
  }
}
function onPointerUp(e) {
  const d = drag.value
  drag.value = null
  if (!d) return
  if (d.kind === 'move') {
    if (d.moved) persist()
    else if (d.id && d.add) toggleSel(d.id)
    else if (d.id) { selectOnly(d.id); emit('details', d.id) } // the same pop-up as on the board
  } else if (d.kind === 'pan' && !d.moved) {
    selectOnly()
  } else if (d.kind === 'link' && d.over) {
    const r = vp.value.getBoundingClientRect()
    if (between(d.from, d.over)) return say(t('These two are already linked'), true)
    menu.value = { kind: 'relate', from: d.from, to: d.over, x: e.clientX - r.left, y: e.clientY - r.top }
  }
}
const linkPreview = computed(() => {
  const d = drag.value
  if (d?.kind !== 'link') return ''
  const a = place(d.from)
  const b = d.over ? place(d.over) : { x: d.x - W / 2, y: d.y - H / 2 }
  return elbow(a, b)
})

// Keyboard: arrows move the focused card (or its frame), Enter opens its details.
function onCardKey(e, n) {
  const step = e.shiftKey ? 64 : 16
  const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key]
  if (move) {
    e.preventDefault()
    const m = moversFor(selection.value.has(n.id) ? [...selection.value] : [n.id])
    for (const f of m.frames) gpos[f.key] = { x: f.x + move[0], y: f.y + move[1] }
    for (const c of m.cards) Object.assign(nodes.value[c.id], { x: c.x + move[0], y: c.y + move[1] })
    persist()
  } else if (e.key === 'Enter') {
    e.preventDefault()
    selectOnly(n.id)
    emit('details', n.id)
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && canTakeOff(n)) {
    e.preventDefault()
    takeOff(n.id)
  }
}

// ----- linking and unlinking -----
const busy = ref(false)
const RELATIONS = [
  { type: 'child', label: 'is a child of' }, // the card dropped on, to the one dragged from
  { type: 'parent', label: 'is the parent of' },
  { type: 'normal', label: 'is related to' },
]
const inverse = (type) => (type === 'child' ? 'parent' : type === 'parent' ? 'child' : 'normal')

// `other` becomes `type` of `id` (as api.ticketLinks() would say from `id`).
async function relate(id, other, type) {
  const a = nodes.value[id].t
  const b = nodes.value[other].t
  menu.value = null
  if (busy.value) return
  busy.value = true
  try {
    if (canChange(a)) await api.linkTicket(type, b.number, a.id)
    else if (canChange(b)) await api.linkTicket(inverse(type), a.number, b.id)
    else throw new Error(t('You may not change either ticket'))
    sessionStorage.removeItem(CACHE_KEY)
    const before = placesNow()
    addEdge(id, other, type)
    settle(before)
    say(t('Linked #%s and #%s', a.number, b.number))
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else say(t('Not linked: %s', e.message), true)
  } finally {
    busy.value = false
  }
}
async function unlinkEdge(key) {
  const e = edges.value[key]
  if (!e || busy.value) return
  const a = nodes.value[e.from].t
  const b = nodes.value[e.to].t
  busy.value = true
  try {
    // From `b`'s side, `a` is its parent (or related); from `a`'s side, `b` is its child.
    if (canChange(b)) await api.unlinkTicket(e.type === 'child' ? 'parent' : 'normal', a.id, b.id)
    else if (canChange(a)) await api.unlinkTicket(e.type === 'child' ? 'child' : 'normal', b.id, a.id)
    else throw new Error(t('You may not change either ticket'))
    sessionStorage.removeItem(CACHE_KEY)
    const before = placesNow()
    delete edges.value[key]
    settle(before)
    const left = menu.value?.keys?.filter((k) => k !== key && edges.value[k])
    menu.value = left?.length ? { ...menu.value, keys: left } : null
    say(t('Link removed'))
  } catch (err) {
    if (err instanceof api.NotLoggedIn) emit('login')
    else say(t('Not removed: %s', err.message), true)
  } finally {
    busy.value = false
  }
}
const edgeText = (e) => {
  const a = nodes.value[e.from]?.t, b = nodes.value[e.to]?.t
  if (!a || !b) return ''
  return e.type === 'child' ? t('#%s is the parent of #%s', a.number, b.number) : t('#%s is related to #%s', a.number, b.number)
}
const menuEdges = computed(() => (menu.value?.kind === 'edges' ? menu.value.keys.map((k) => edges.value[k]).filter(Boolean) : []))

const notice = ref(null)
let noticeTimer
function say(text, isError = false) {
  notice.value = { text, isError }
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => (notice.value = null), isError ? 6000 : 2600)
}

function onKey(e) {
  if (e.key === 'Escape') { menu.value = null; drag.value = null; selectOnly() }
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable
  if ((e.metaKey || e.ctrlKey) && e.key === 'a' && !typing) {
    e.preventDefault()
    selectOnly(...nodeList.value.map((n) => n.id))
  }
}

// ----- bulk changes on the selection: state, owner -----
const selTickets = computed(() => [...selection.value].map((id) => nodes.value[id]?.t).filter(Boolean))
const common = (field) => {
  const vals = new Set(selTickets.value.map((tk) => tk[field]))
  return vals.size === 1 ? [...vals][0] : null
}
const stateOptions = computed(() =>
  props.states
    .filter((s) => s.active !== false && !isHidden(s))
    .sort((a, b) => laneRank(a) - laneRank(b) || a.id - b.id)
    .map((s) => ({ id: s.id, label: tName(s.name) })),
)
// Agents who may own every selected ticket (full access to each group).
const ownerOptions = computed(() => {
  const groupIds = [...new Set(selTickets.value.map((tk) => tk.group_id))]
  const canOwn = (u) => groupIds.every((g) => (u.group_ids?.[g] || u.group_ids?.[String(g)] || []).includes('full'))
  const nameOf = (u) => agentName(u)
  return [
    { id: 1, label: t('No owner'), muted: true },
    ...agents.value
      .filter((u) => u.active !== false && canOwn(u))
      .sort((a, b) => (a.id === props.meId ? -1 : b.id === props.meId ? 1 : nameOf(a).localeCompare(nameOf(b))))
      .map((u) => ({
        id: u.id,
        label: u.id === props.meId ? t('%s (you)', nameOf(u)) : nameOf(u),
        initials: nameOf(u).split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase(),
      })),
  ]
})
const bulkBusy = ref(false)
async function bulk(changesFor, doneText) {
  if (bulkBusy.value) return
  bulkBusy.value = true
  const before = placesNow()
  let done = 0, failed = 0, lastError = ''
  try {
    await pool([...selection.value], 4, async (id) => {
      const n = nodes.value[id]
      const changes = n && changesFor(n.t)
      if (!changes) return
      if (!canChange(n.t)) { failed++; lastError = t('no permission for #%s', n.t.number); return }
      try {
        const saved = await api.updateTicket(id, changes)
        n.t = { ...n.t, ...saved }
        emit('updated', saved)
        done++
      } catch (e) {
        if (e instanceof api.NotLoggedIn) throw e
        failed++
        lastError = e.message
      }
    })
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
  } finally {
    bulkBusy.value = false
  }
  if (done) sessionStorage.removeItem(CACHE_KEY)
  settle(before)
  if (failed) say(t('%s changed, %s not: %s', done, failed, lastError), true)
  else if (done) say(doneText(done))
}
function bulkState(stateId) {
  const st = props.states.find((s) => s.id === stateId)
  if (!st) return
  bulk(
    (tk) => {
      if (tk.state_id === stateId) return null
      const changes = { state_id: stateId }
      if (isPending(st) && !isPending(stateOf(tk) || {})) changes.pending_time = api.defaultPendingTime()
      return changes
    },
    (n) => (n === 1 ? t('1 ticket moved to %s', tName(st.name)) : t('%s tickets moved to %s', n, tName(st.name))),
  )
}
function bulkOwner(ownerId) {
  const who = ownerOptions.value.find((o) => o.id === ownerId)
  bulk(
    (tk) => (tk.owner_id === ownerId ? null : { owner_id: ownerId }),
    (n) => (ownerId === 1 ? t('Owner removed from %s tickets', n) : t('%s tickets assigned to %s', n, who?.label || '')),
  )
}
// ----- changes made elsewhere (the details pop-up) -----
// Ticket fields: follow the board's copy (state, owner, title…); status frames regroup.
watch(
  () => props.board.map((tk) => `${tk.id}:${tk.updated_at}:${tk.state_id}:${tk.owner_id}`).join(),
  () => {
    const before = placesNow()
    let changed = false
    for (const tk of props.board) {
      const n = nodes.value[tk.id]
      if (n && (n.t.updated_at !== tk.updated_at || n.t.state_id !== tk.state_id || n.t.owner_id !== tk.owner_id)) {
        n.t = { ...n.t, ...tk }
        changed = true
      }
    }
    if (changed) settle(before)
  },
)
// Links of one ticket, read again (after its pop-up closes): lines and cards follow.
async function refreshLinks(id) {
  let links
  try {
    links = await api.ticketLinks(id)
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    return
  }
  const now = new Set(links.map((l) => l.ticket.id))
  const touching = Object.values(edges.value).filter((e) => e.from === id || e.to === id)
  const same = touching.length === links.length && touching.every((e) => now.has(e.from === id ? e.to : e.from))
  if (same) return
  sessionStorage.removeItem(CACHE_KEY)
  const before = placesNow()
  for (const e of touching) delete edges.value[e.key]
  if (links.length && !nodes.value[id]) {
    const tk = findBoard(id)
    if (tk) addNode(tk, null)
  }
  if (nodes.value[id]) {
    for (const l of links) {
      if (!nodes.value[l.ticket.id]) addNode(findBoard(l.ticket.id) || l.ticket, null)
      addEdge(id, l.ticket.id, l.type)
    }
  }
  settle(before)
}
defineExpose({ refreshLinks })

onMounted(() => {
  load()
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  clearTimeout(noticeTimer)
  clearTimeout(pointTimer)
  clearTimeout(glideTimer)
})

</script>

<template>
  <div class="mp" :class="{ 'is-tray-open': trayOpen }">
    <!-- Tray: the board's other tickets -->
    <aside v-if="trayOpen" class="mp-tray" :aria-label="t('Tickets on the board')">
      <header class="mp-tray-head">
        <span>{{ t('On the board') }}</span>
        <span class="mp-count">{{ trayQuery.trim() ? `${tray.length} / ${inTray.length}` : inTray.length }}</span>
        <button type="button" class="mp-icon" :title="t('Hide the list')" :aria-label="t('Hide the list')" @click="trayOpen = false">
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M14 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </header>
      <label class="mp-tray-search">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m16 16 4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        <input
          ref="trayInput"
          v-model="trayQuery"
          type="search"
          :placeholder="t('Search the board')"
          :aria-label="t('Search the board tickets')"
          @keydown.esc.stop="trayQuery = ''"
        />
        <button
          v-if="trayQuery"
          type="button"
          class="mp-tray-clear"
          :title="t('Clear')"
          :aria-label="t('Clear')"
          @click="trayQuery = ''; trayInput?.focus()"
        ><svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>
      </label>
      <p class="mp-tray-hint">{{ t('Drag a ticket onto the map, then pull a line from the edge of a card to connect it') }}</p>
      <ul class="mp-tray-list">
        <li
          v-for="tk in tray"
          :key="tk.id"
          class="mp-tray-item"
          draggable="true"
          :title="tk.title"
          @dragstart="onTrayDragStart($event, tk)"
          @dragend="dropping = false"
        >
          <span class="mp-state" :class="`is-${toneOf(stateOf(tk) || {})}`"><span class="tp-dot"></span></span>
          <span class="mp-num">#{{ tk.number }}</span>
          <span class="mp-tray-title">{{ tk.title }}</span>
        </li>
        <li v-if="!tray.length" class="mp-tray-empty">{{ trayQuery.trim() ? t('No tickets match') : t('No other tickets') }}</li>
      </ul>
    </aside>

    <!-- Canvas -->
    <div
      ref="vp"
      class="mp-canvas"
      :class="{ 'is-panning': drag?.kind === 'pan', 'is-linking': drag?.kind === 'link', 'is-dropping': dropping }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="drag = null"
      @wheel="onWheel"
      @dragover="onCanvasDragOver"
      @dragleave.self="dropping = false"
      @drop="onCanvasDrop"
    >
      <div class="mp-world" :class="{ 'is-gliding': gliding }" :style="{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }">
        <!-- status frames, under the cards -->
        <div
          v-for="g in groupList"
          :key="g.key"
          class="mp-group"
          :class="[`is-${toneOf(states.find((s) => s.id === g.stateId) || {})}`, {
            'is-faded': !connected.has(g.parent),
            'is-dim': lit && !g.ids.some((id) => lit.has(id)),
            'is-moving': drag?.kind === 'group' && drag.key === g.key && drag.moved,
          }]"
          :style="{ transform: `translate(${gAt(g.key).x}px, ${gAt(g.key).y}px)`, width: `${gWidth(g)}px`, height: `${gHeight(g)}px` }"
          :data-key="g.key"
        >
          <span class="mp-group-head">
            <span class="tp-dot"></span>
            {{ tName(states.find((s) => s.id === g.stateId)?.name || '') }}
            <span class="mp-count">{{ g.ids.length }}</span>
          </span>
        </div>

        <svg class="mp-lines" aria-hidden="true">
          <g
            v-for="b in bundles"
            :key="`b${b.parent}`"
            class="mp-edge is-child"
            :class="{ 'is-faded': !connected.has(b.parent) }"
          >
            <g :data-keys="b.keys.join()" :class="{ 'is-dim': dimLine(b.parent, b.ids), 'is-picked': pickedLine(b.keys) }">
              <path class="mp-edge-hit" :d="b.trunk" />
              <path class="mp-edge-line" :d="b.trunk" />
              <path v-if="b.chev" class="mp-chev" :d="b.chev" />
            </g>
            <g
              v-for="br in b.branches"
              :key="br.key"
              :data-keys="br.keys.join()"
              :class="{ 'is-dim': dimLine(b.parent, br.ids), 'is-picked': pickedLine(br.keys) }"
            >
              <path class="mp-edge-hit" :d="br.d" />
              <path class="mp-edge-line" :d="br.d" />
            </g>
          </g>
          <g
            v-for="l in related"
            :key="l.key"
            class="mp-edge is-normal"
            :class="{ 'is-dim': dimLine(l.from, [l.to]), 'is-faded': !connected.has(l.from) || !connected.has(l.to), 'is-picked': pickedLine([l.key]) }"
            :data-keys="l.key"
          >
            <path class="mp-edge-hit" :d="l.d" />
            <path class="mp-edge-line" :d="l.d" />
          </g>
          <g
            v-for="l in intraLines"
            :key="`i${l.key}`"
            class="mp-edge"
            :class="[`is-${l.type}`, { 'is-dim': dimLine(l.from, [l.to]), 'is-picked': pickedLine([l.key]) }]"
            :data-keys="l.key"
          >
            <path class="mp-edge-hit" :d="l.d" />
            <path class="mp-edge-line" :d="l.d" />
            <path v-if="l.chev" class="mp-chev" :d="l.chev" />
          </g>
          <g v-if="linkPreview" class="mp-edge is-preview">
            <path class="mp-edge-line" :d="linkPreview" />
          </g>
        </svg>

        <div
          v-for="n in nodeList"
          :key="n.id"
          class="mp-node"
          :class="{
            'is-pointed': pointed === n.id,
            'is-grouped': !!groupOf[n.id],
            'is-faded': !connected.has(n.id),
            'is-dim': lit && !lit.has(n.id),
            'is-selected': selection.has(n.id),
            'is-target': drag?.kind === 'link' && drag.over === n.id,
            'is-moving': drag?.kind === 'node' && drag.id === n.id && drag.moved,
          }"
          :style="{ transform: `translate(${place(n.id).x}px, ${place(n.id).y}px)`, width: `${W}px`, height: `${H}px` }"
          :data-id="n.id"
          tabindex="0"
          role="group"
          :aria-label="`#${n.t.number} ${n.t.title}`"
          @pointerenter="!drag && (hot = n.id)"
          @pointerleave="hot = null"
          @keydown="onCardKey($event, n)"
        >
          <span class="mp-node-top">
            <span class="mp-state" :class="`is-${toneOf(stateOf(n.t) || {})}`"><span class="tp-dot"></span>{{ stateOf(n.t) ? tName(stateOf(n.t).name) : '' }}</span>
            <span class="mp-num">#{{ n.t.number }}</span>
          </span>
          <span class="mp-node-title">{{ n.t.title || t('(no title)') }}</span>
          <span v-if="ownerOf(n.t)" class="mp-node-owner">{{ ownerOf(n.t) }}</span>

          <span class="mp-node-acts">
            <a
              class="mp-icon"
              :href="api.boardTicketUrl(n.id, true)"
              :title="t('Open #%s', n.t.number)"
              :aria-label="t('Open #%s', n.t.number)"
              @click.exact.prevent="emit('open', n.id)"
            ><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M14 5h5v5M19 5l-8 8M17 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></a>
            <button
              v-if="canTakeOff(n)"
              type="button"
              class="mp-icon"
              :title="t('Take off the map')"
              :aria-label="t('Take off the map')"
              @click="takeOff(n.id)"
            ><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
          </span>

          <!-- pull from the edge of a card to link it to another -->
          <button type="button" class="mp-port is-right" :data-id="n.id" :title="t('Drag onto another ticket to link them')" :aria-label="t('Link #%s to another ticket', n.t.number)" tabindex="-1"></button>
          <button v-if="!groupOf[n.id]" type="button" class="mp-port is-bottom" :data-id="n.id" :title="t('Drag onto another ticket to link them')" tabindex="-1" aria-hidden="true"></button>
        </div>

        <div
          v-if="boxRect"
          class="mp-box"
          :style="{ transform: `translate(${boxRect.x}px, ${boxRect.y}px)`, width: `${boxRect.w}px`, height: `${boxRect.h}px`, borderWidth: `${1 / view.k}px` }"
        ></div>
      </div>

      <!-- Bulk changes on the selected cards -->
      <div v-if="selection.size > 1" class="mp-tools mp-bulk" role="toolbar" :aria-label="t('Selected tickets')">
        <span class="mp-bulk-count">{{ selection.size === 1 ? t('1 selected') : t('%s selected', selection.size) }}</span>
        <span class="mp-sep"></span>
        <div class="mp-bulk-field">
          <span>{{ t('State') }}</span>
          <SearchSelect
            :value="common('state_id')"
            :options="stateOptions"
            :placeholder="t('Mixed')"
            :search-label="t('Search states')"
            :empty-text="t('No states match')"
            :disabled="bulkBusy"
            @change="bulkState"
          />
        </div>
        <div class="mp-bulk-field">
          <span>{{ t('Owner') }}</span>
          <SearchSelect
            :value="common('owner_id')"
            :options="ownerOptions"
            :placeholder="t('Mixed')"
            :search-label="t('Search agents')"
            :empty-text="t('No agent can own all of these')"
            avatars
            :disabled="bulkBusy"
            @change="bulkOwner"
          />
        </div>
        <span v-if="bulkBusy" class="lm-spin" aria-hidden="true"></span>
        <button type="button" class="mp-icon" :title="t('Clear the selection (Esc)')" :aria-label="t('Clear the selection (Esc)')" @click="selectOnly()">
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>
      </div>

      <div class="mp-tools mp-dock">
        <!-- reading links: a green line fills this bar's bottom edge, left to right -->
        <span
          v-if="progress"
          class="mp-dock-progress"
          role="progressbar"
          :aria-label="t('Reading links')"
          :aria-valuemin="0"
          :aria-valuemax="progress.total"
          :aria-valuenow="progress.done"
        ><span :style="{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }"></span></span>
        <button v-if="!trayOpen" type="button" class="mp-icon" :title="t('Show the board tickets')" :aria-label="t('Show the board tickets')" @click="trayOpen = true">
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>
        <span v-if="!trayOpen" class="mp-sep"></span>
        <button type="button" class="mp-icon" :title="t('Zoom out')" :aria-label="t('Zoom out')" @click="zoomAt(1 / 1.2)">
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M6 12h12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>
        <span class="mp-zoom">{{ Math.round(view.k * 100) }}%</span>
        <button type="button" class="mp-icon" :title="t('Zoom in')" :aria-label="t('Zoom in')" @click="zoomAt(1.2)">
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 6v12M6 12h12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>
        <button type="button" class="mp-icon" :title="t('Fit to screen')" :aria-label="t('Fit to screen')" @click="fit">
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>
        <button type="button" class="mp-icon" :title="t('Arrange again')" :aria-label="t('Arrange again')" @click="rearrange">
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="5" rx="1.2"/><rect x="3" y="16" width="6" height="5" rx="1.2"/><rect x="15" y="16" width="6" height="5" rx="1.2"/><path d="M12 8v4M6 16v-2h12v2"/></g></svg>
        </button>
        <button
          type="button"
          class="mp-icon"
          :disabled="!!progress"
          :title="t('Read the links again')"
          :aria-label="t('Read the links again')"
          @click="load"
        ><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </div>

      <div class="mp-tools mp-legend" aria-hidden="true">
        <span><svg width="24" height="10"><path d="M2 5h20" class="mp-legend-line"/></svg>{{ t('Parent → child') }}</span>
        <span class="is-normal"><svg width="24" height="10"><path d="M2 5h20" class="mp-legend-line"/></svg>{{ t('Related') }}</span>
      </div>

      <!-- Pop-overs -->
      <div v-if="menu?.kind === 'relate'" class="mp-menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" role="menu">
        <p class="mp-menu-head">#{{ nodes[menu.to]?.t.number }} …</p>
        <button
          v-for="r in RELATIONS"
          :key="r.type"
          type="button"
          role="menuitem"
          class="mp-menu-item"
          :disabled="busy"
          @click="relate(menu.from, menu.to, r.type)"
        >{{ t(r.label) }} <strong>#{{ nodes[menu.from]?.t.number }}</strong></button>
      </div>
      <div v-else-if="menuEdges.length" class="mp-menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" role="menu">
        <template v-if="menuEdges.length === 1">
          <p class="mp-menu-head">{{ edgeText(menuEdges[0]) }}</p>
          <button type="button" role="menuitem" class="mp-menu-item is-danger" :disabled="busy" @click="unlinkEdge(menuEdges[0].key)">{{ t('Remove link') }}</button>
        </template>
        <template v-else>
          <p class="mp-menu-head">{{ t('Remove a link') }}</p>
          <button
            v-for="e in menuEdges"
            :key="e.key"
            type="button"
            role="menuitem"
            class="mp-menu-item is-unlink"
            :disabled="busy"
            :title="edgeText(e)"
            @click="unlinkEdge(e.key)"
          ><span class="mp-num">#{{ nodes[e.to]?.t.number }}</span> <span class="mp-menu-title">{{ nodes[e.to]?.t.title }}</span></button>
        </template>
      </div>

      <p v-if="!loading && !error && !nodeList.length" class="mp-status">{{ t('No linked tickets on the board yet. Drag tickets from the list and connect them.') }}</p>
      <p v-else-if="error" class="mp-status is-error">{{ t('Zammad answered: %s', error) }} <button type="button" class="bd-btn" @click="load">{{ t('Try again') }}</button></p>
      <div v-if="notice" class="tp-notice mp-notice" :class="{ 'is-error': notice.isError }" role="status">{{ notice.text }}</div>
    </div>
  </div>
</template>
