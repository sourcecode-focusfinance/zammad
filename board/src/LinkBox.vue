<script setup>
// Link this ticket to another one, as a two-step modal:
//   1. how they relate: this ticket branches to a child, this ticket is a child
//      of a parent, or the two are just related (<->);
//   2. which tickets: latest tickets first, search by number or title, tick
//      as many as needed (click, or ↑ ↓ + Space/Enter), then "Link".
// Ticks survive a new search. Zammad stores each as "the other ticket is
// <type> of this one".
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as api from './api.js'
import { fmtAge, t, tName } from './i18n.js'
import { agentName } from './richText.js'
import { toneOf } from './states.js'

const props = defineProps({
  ticket: { type: Object, required: true },
  linkedIds: { type: Array, default: () => [] }, // tickets already linked: shown, not offered
  states: { type: Array, default: () => [] },
  agents: { type: Array, default: () => [] }, // to name each ticket's owner
})
const emit = defineEmits(['linked', 'cancel', 'login'])

// `type` = what the picked ticket becomes for this one.
const KINDS = [
  { type: 'child', label: 'Link a child', hint: 'This ticket branches to the one you pick' },
  { type: 'parent', label: 'Link a parent', hint: 'This ticket is a child of the one you pick' },
  { type: 'normal', label: 'Link as related', hint: 'The two tickets are related, nothing more' },
]
const step = ref(1)
const type = ref(null)
const kind = computed(() => KINDS.find((k) => k.type === type.value))

const query = ref('')
const recent = ref([])
const recentLoading = ref(false)
const results = ref([])
const active = ref(0) // index of the highlighted row
const searching = ref(false)
const searched = ref(false)
const picked = ref(new Map()) // id -> ticket, ticked to be linked
const saving = ref(false)
const error = ref('')
const input = ref(null)
const list = ref(null)
const kindBtns = ref([])
let timer
let seq = 0

const stateOf = (r) => props.states.find((s) => s.id === r.state_id)
// The assigned agent's name; '' when nobody is (owner 1 = Zammad's "nobody").
const ownerOf = (r) => {
  const u = r.owner_id && r.owner_id !== 1 ? props.agents.find((a) => a.id === r.owner_id) : null
  return u ? agentName(u) : ''
}
const isLinked = (r) => props.linkedIds.includes(r.id)
const isPicked = (r) => picked.value.has(r.id)
const asList = (found) => (Array.isArray(found) ? found : found?.tickets || []).filter((tk) => tk.id !== props.ticket.id)
const trimmed = computed(() => query.value.trim().replace(/^#/, ''))
const showingRecent = computed(() => !trimmed.value)
const rows = computed(() => (showingRecent.value ? recent.value : results.value))

const firstFree = (arr) => Math.max(0, arr.findIndex((r) => !isLinked(r)))

async function loadRecent() {
  if (recent.value.length || recentLoading.value) return
  recentLoading.value = true
  try {
    recent.value = asList(await api.recentTickets(12))
    if (showingRecent.value) active.value = firstFree(recent.value)
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
  } finally {
    recentLoading.value = false
  }
}

watch(query, () => {
  clearTimeout(timer)
  error.value = ''
  const q = trimmed.value
  if (!q || (q.length < 2 && !/^\d+$/.test(q))) {
    seq++
    results.value = []
    searched.value = false
    searching.value = false
    active.value = firstFree(rows.value)
    return
  }
  timer = setTimeout(async () => {
    const mine = ++seq
    searching.value = true
    try {
      const found = asList(await api.searchTickets(q, 20, { expand: true }))
      if (mine !== seq) return
      results.value = found
      active.value = firstFree(found)
      searched.value = true
    } catch (e) {
      if (mine !== seq) return
      if (e instanceof api.NotLoggedIn) emit('login')
      results.value = []
    } finally {
      if (mine === seq) searching.value = false
    }
  }, 200)
})

function choose(k) {
  type.value = k.type
  step.value = 2
  error.value = ''
  loadRecent()
  nextTick(() => input.value?.focus())
}
function back() {
  step.value = 1
  nextTick(() => kindBtns.value[KINDS.findIndex((k) => k.type === type.value)]?.focus())
}

function toggle(r) {
  if (!r || isLinked(r) || saving.value) return
  const m = new Map(picked.value)
  m.has(r.id) ? m.delete(r.id) : m.set(r.id, r)
  picked.value = m
}

// Links every ticked ticket, one after the other; keeps the ones that failed ticked.
async function linkPicked() {
  if (!picked.value.size || saving.value) return
  saving.value = true
  error.value = ''
  const failed = new Map()
  let done = 0
  let lastError = ''
  for (const r of picked.value.values()) {
    try {
      await api.linkTicket(type.value, r.number, props.ticket.id)
      done++
    } catch (e) {
      if (e instanceof api.NotLoggedIn) { emit('login'); saving.value = false; return }
      failed.set(r.id, r)
      lastError = e.message
    }
  }
  saving.value = false
  picked.value = failed
  if (done) emit('linked', done)
  if (failed.size) error.value = t('Not linked: %s', lastError)
  else emit('cancel')
}

function move(step) {
  const n = rows.value.length
  if (!n) return
  let i = active.value
  for (let k = 0; k < n; k++) {
    i = (i + step + n) % n
    if (!isLinked(rows.value[i])) break
  }
  active.value = i
  nextTick(() => list.value?.querySelector('.lm-item.is-active')?.scrollIntoView({ block: 'nearest' }))
}

function onKeydown(e) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); emit('cancel'); return }
  if (step.value === 1) {
    const i = kindBtns.value.indexOf(document.activeElement)
    if (['1', '2', '3'].includes(e.key)) { e.preventDefault(); choose(KINDS[Number(e.key) - 1]) }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); kindBtns.value[(i + 1) % KINDS.length]?.focus() }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); kindBtns.value[(i - 1 + KINDS.length) % KINDS.length]?.focus() }
    return
  }
  if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
  else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); linkPicked() }
  else if (e.key === 'Enter' && e.target === input.value) { e.preventDefault(); toggle(rows.value[active.value]) }
  else if (e.key === 'Backspace' && e.target === input.value && !query.value) { e.preventDefault(); back() }
}

onMounted(() => kindBtns.value[0]?.focus())
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <Teleport to="body">
    <div class="tp-layer lm-layer" @keydown="onKeydown">
      <div class="tp-scrim" @click="emit('cancel')"></div>
      <section class="lm" role="dialog" aria-modal="true" aria-labelledby="lm-heading">
        <header class="lm-head">
          <h2 id="lm-heading" class="lm-heading">{{ t('Link a ticket') }}</h2>
          <ol class="lm-steps" :aria-label="t('Steps')">
            <li :class="{ 'is-current': step === 1, 'is-done': step > 1 }" :aria-current="step === 1 ? 'step' : undefined">
              <button type="button" class="lm-step" :disabled="step === 1" @click="back"><span class="lm-step-n">1</span>{{ t('Relation') }}</button>
            </li>
            <li class="lm-steps-line" aria-hidden="true"></li>
            <li :class="{ 'is-current': step === 2 }" :aria-current="step === 2 ? 'step' : undefined">
              <span class="lm-step"><span class="lm-step-n">2</span>{{ t('Ticket') }}</span>
            </li>
          </ol>
        </header>

        <!-- Step 1: how they relate -->
        <div v-if="step === 1" class="lm-body lm-kinds" role="group" :aria-label="t('Relation')">
          <button
            v-for="(k, i) in KINDS"
            :key="k.type"
            :ref="(el) => (kindBtns[i] = el)"
            type="button"
            class="lm-kind"
            :class="{ 'is-picked': type === k.type }"
            @click="choose(k)"
          >
            <span class="lm-kind-text">
              <span class="lm-kind-label">{{ t(k.label) }}</span>
              <span class="lm-kind-hint">{{ t(k.hint) }}</span>
            </span>

            <!-- this ticket → branch → the one to find -->
            <span v-if="k.type === 'child'" class="lm-diag is-tree" aria-hidden="true">
              <span class="lm-node is-self">{{ ticket.title }}</span>
              <span class="lm-branch"><span class="lm-node is-other">{{ t('Ticket to find') }}</span></span>
            </span>
            <!-- the one to find → branch → this ticket -->
            <span v-else-if="k.type === 'parent'" class="lm-diag is-tree" aria-hidden="true">
              <span class="lm-node is-other">{{ t('Ticket to find') }}</span>
              <span class="lm-branch"><span class="lm-node is-self">{{ ticket.title }}</span></span>
            </span>
            <!-- this ticket <-> the one to find -->
            <span v-else class="lm-diag is-pair" aria-hidden="true">
              <span class="lm-node is-self">{{ ticket.title }}</span>
              <svg class="lm-both" viewBox="0 0 24 12" width="24" height="12"><path d="M4 6h16M7 2.5 3.5 6 7 9.5M17 2.5 20.5 6 17 9.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span class="lm-node is-other">{{ t('Ticket to find') }}</span>
            </span>

            <kbd class="lm-kind-key">{{ i + 1 }}</kbd>
          </button>
        </div>

        <!-- Step 2: which ticket -->
        <template v-else>
          <div class="lm-chosen">
            <span class="lm-chosen-label">{{ t(kind.label) }}</span>
            <span class="lm-chosen-text">{{ t(kind.hint) }}</span>
            <button type="button" class="tp-quiet lm-change" @click="back">{{ t('Change') }}</button>
          </div>

          <label class="lm-search">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m16 16 4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
            <input
              ref="input"
              v-model="query"
              type="search"
              :placeholder="t('Ticket number or title')"
              :aria-label="t('Ticket number or title')"
              role="combobox"
              aria-controls="lm-list"
              :aria-expanded="rows.length > 0"
              :aria-activedescendant="rows.length ? `lm-opt-${rows[active]?.id}` : undefined"
            />
            <span v-if="searching || (showingRecent && recentLoading)" class="lm-spin" aria-hidden="true"></span>
          </label>

          <div class="lm-body">
            <p v-if="showingRecent && recent.length" class="lm-section">{{ t('Latest tickets') }}</p>
            <ul v-if="rows.length" id="lm-list" ref="list" class="lm-list" role="listbox" aria-multiselectable="true">
              <li
                v-for="(r, i) in rows"
                :id="`lm-opt-${r.id}`"
                :key="r.id"
                role="option"
                class="lm-item"
                :class="{ 'is-active': i === active, 'is-linked': isLinked(r), 'is-picked': isPicked(r) }"
                :aria-selected="isPicked(r) || isLinked(r)"
                :aria-disabled="isLinked(r) || undefined"
                @mousemove="!isLinked(r) && (active = i)"
                @click="active = i; toggle(r)"
              >
                <span class="lm-tick" aria-hidden="true">
                  <svg viewBox="0 0 16 16"><path d="M4 8.2 6.8 11 12 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </span>
                <span class="lm-main">
                  <span class="lm-title">{{ r.title || t('(no title)') }}</span>
                  <span class="lm-meta">
                    <span class="lm-state" :class="`is-${toneOf(stateOf(r) || { name: r.state })}`"><span class="tp-dot"></span>{{ tName(stateOf(r)?.name || r.state) }}</span>
                    <span v-if="ownerOf(r)" class="lm-owner" :title="t('Owner')">{{ ownerOf(r) }}</span>
                    <span v-if="r.group">{{ r.group }}</span>
                    <span v-if="r.updated_at">{{ fmtAge(r.updated_at) }}</span>
                  </span>
                </span>
                <span v-if="isLinked(r)" class="lm-side">{{ t('Linked') }}</span>
              </li>
            </ul>
            <p v-else-if="searched && !searching" class="lm-hint">{{ t('No other tickets match') }}</p>
            <p v-else-if="!searching && !recentLoading" class="lm-hint">{{ t('Type a ticket number or words from its title') }}</p>
          </div>
        </template>

        <footer class="lm-foot">
          <p v-if="error" class="mb-error" role="alert">{{ error }}</p>
          <span v-else class="lm-keys">{{ step === 1 ? t('1 2 3 to choose · Esc to close') : t('↑ ↓ to move · Enter to tick · ⌘ Enter to link') }}</span>
          <div class="lm-foot-btns">
            <button class="bd-btn" type="button" @click="emit('cancel')">{{ t('Cancel') }}</button>
            <button
              v-if="step === 2"
              class="bd-btn is-primary"
              type="button"
              :disabled="!picked.size || saving"
              @click="linkPicked"
            >{{ saving ? t('Linking') : picked.size > 1 ? t('Link %s tickets', picked.size) : t('Link') }}</button>
          </div>
        </footer>
      </section>
    </div>
  </Teleport>
</template>
