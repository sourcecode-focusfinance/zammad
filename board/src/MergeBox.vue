<script setup>
// Merge this ticket into another one, in a modal like LinkBox's:
//   1. pick the target: latest tickets first, search by number or title,
//      click or ↑ ↓ + Enter;
//   2. confirm, because Zammad can't undo a merge.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as api from './api.js'
import { fmtAge, t, tName } from './i18n.js'
import { agentName } from './richText.js'
import { toneOf } from './states.js'

const props = defineProps({
  ticket: { type: Object, required: true }, // the source ticket
  states: { type: Array, default: () => [] },
  agents: { type: Array, default: () => [] }, // to name each ticket's owner
})
const emit = defineEmits(['merged', 'cancel', 'login'])

const step = ref(1)
const query = ref('')
const recent = ref([])
const recentLoading = ref(false)
const results = ref([])
const active = ref(0)
const searching = ref(false)
const searched = ref(false)
const target = ref(null)
const merging = ref(false)
const error = ref('')
const input = ref(null)
const list = ref(null)
const confirmBtn = ref(null)
let timer
let seq = 0

const stateOf = (r) => props.states.find((s) => s.id === r.state_id)
// The assigned agent's name; '' when nobody is (owner 1 = Zammad's "nobody").
const ownerOf = (r) => {
  const u = r.owner_id && r.owner_id !== 1 ? props.agents.find((a) => a.id === r.owner_id) : null
  return u ? agentName(u) : ''
}
const asList = (found) => (Array.isArray(found) ? found : found?.tickets || []).filter((tk) => tk.id !== props.ticket.id)
const trimmed = computed(() => query.value.trim().replace(/^#/, ''))
const showingRecent = computed(() => !trimmed.value)
const rows = computed(() => (showingRecent.value ? recent.value : results.value))

async function loadRecent() {
  recentLoading.value = true
  try {
    recent.value = asList(await api.recentTickets(12))
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
  } finally {
    recentLoading.value = false
  }
}

watch(query, () => {
  clearTimeout(timer)
  error.value = ''
  active.value = 0
  const q = trimmed.value
  if (!q || (q.length < 2 && !/^\d+$/.test(q))) {
    seq++
    results.value = []
    searched.value = false
    searching.value = false
    return
  }
  timer = setTimeout(async () => {
    const mine = ++seq
    searching.value = true
    try {
      const found = asList(await api.searchTickets(q, 20, { expand: true }))
      if (mine !== seq) return
      results.value = found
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

function pick(r) {
  if (!r) return
  target.value = r
  step.value = 2
  error.value = ''
  nextTick(() => confirmBtn.value?.focus())
}
function back() {
  if (merging.value) return
  step.value = 1
  nextTick(() => input.value?.focus())
}

async function merge() {
  merging.value = true
  error.value = ''
  try {
    await api.mergeTicket(props.ticket.id, target.value.number)
    emit('merged', target.value)
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else error.value = e.message
  } finally {
    merging.value = false
  }
}

function move(by) {
  const n = rows.value.length
  if (!n) return
  active.value = (active.value + by + n) % n
  nextTick(() => list.value?.querySelector('.lm-item.is-active')?.scrollIntoView({ block: 'nearest' }))
}

function onKeydown(e) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!merging.value) emit('cancel'); return }
  if (step.value !== 1) return
  if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
  else if (e.key === 'Enter' && e.target === input.value) { e.preventDefault(); pick(rows.value[active.value]) }
}

onMounted(() => {
  input.value?.focus()
  loadRecent()
})
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <Teleport to="body">
    <div class="tp-layer lm-layer" @keydown="onKeydown">
      <div class="tp-scrim" @click="!merging && emit('cancel')"></div>
      <section class="lm" role="dialog" aria-modal="true" aria-labelledby="mm-heading">
        <header class="lm-head">
          <h2 id="mm-heading" class="lm-heading">{{ t('Merge #%s into', ticket.number) }}</h2>
          <ol class="lm-steps" :aria-label="t('Steps')">
            <li :class="{ 'is-current': step === 1, 'is-done': step > 1 }" :aria-current="step === 1 ? 'step' : undefined">
              <button type="button" class="lm-step" :disabled="step === 1 || merging" @click="back"><span class="lm-step-n">1</span>{{ t('Ticket') }}</button>
            </li>
            <li class="lm-steps-line" aria-hidden="true"></li>
            <li :class="{ 'is-current': step === 2 }" :aria-current="step === 2 ? 'step' : undefined">
              <span class="lm-step"><span class="lm-step-n">2</span>{{ t('Confirm') }}</span>
            </li>
          </ol>
        </header>

        <!-- Step 1: which ticket -->
        <template v-if="step === 1">
          <label class="lm-search">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m16 16 4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
            <input
              ref="input"
              v-model="query"
              type="search"
              :placeholder="t('Ticket number or title')"
              :aria-label="t('Ticket number or title')"
              role="combobox"
              aria-controls="mm-list"
              :aria-expanded="rows.length > 0"
              :aria-activedescendant="rows.length ? `mm-opt-${rows[active]?.id}` : undefined"
            />
            <span v-if="searching || (showingRecent && recentLoading)" class="lm-spin" aria-hidden="true"></span>
          </label>

          <div class="lm-body">
            <p v-if="showingRecent && recent.length" class="lm-section">{{ t('Latest tickets') }}</p>
            <ul v-if="rows.length" id="mm-list" ref="list" class="lm-list" role="listbox">
              <li
                v-for="(r, i) in rows"
                :id="`mm-opt-${r.id}`"
                :key="r.id"
                role="option"
                class="lm-item"
                :class="{ 'is-active': i === active }"
                :aria-selected="i === active"
                @mousemove="active = i"
                @click="pick(r)"
              >
                <span class="lm-main">
                  <span class="lm-title">{{ r.title || t('(no title)') }}</span>
                  <span class="lm-meta">
                    <span class="lm-state" :class="`is-${toneOf(stateOf(r) || { name: r.state })}`"><span class="tp-dot"></span>{{ tName(stateOf(r)?.name || r.state) }}</span>
                    <span v-if="ownerOf(r)" class="lm-owner" :title="t('Owner')">{{ ownerOf(r) }}</span>
                    <span v-if="r.group">{{ r.group }}</span>
                    <span v-if="r.updated_at">{{ fmtAge(r.updated_at) }}</span>
                  </span>
                </span>
                <kbd v-if="i === active" class="lm-side lm-enter">↵</kbd>
              </li>
            </ul>
            <p v-else-if="searched && !searching" class="lm-hint">{{ t('No other tickets match') }}</p>
            <p v-else-if="!searching && !recentLoading" class="lm-hint">{{ t('Type a ticket number or words from its title') }}</p>
          </div>
        </template>

        <!-- Step 2: confirm -->
        <div v-else class="lm-body mm-confirm">
          <div class="mm-flow" aria-hidden="true">
            <span class="lm-node is-self">{{ ticket.title }}</span>
            <svg class="mm-arrow" viewBox="0 0 24 24" width="18" height="18"><path d="M12 5v14M6 13l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
            <span class="lm-node is-self">{{ target.title }}</span>
          </div>
          <p class="mm-text">
            {{ t("Its messages move to #%s and this ticket is closed as merged. This can't be undone.", target.number) }}
          </p>
        </div>

        <footer class="lm-foot">
          <p v-if="error" class="mb-error" role="alert">{{ error }}</p>
          <span v-else class="lm-keys">{{ step === 1 ? t('↑ ↓ to move · Enter to choose · Esc to close') : '' }}</span>
          <div class="lm-foot-btns">
            <button v-if="step === 1" class="bd-btn" type="button" @click="emit('cancel')">{{ t('Cancel') }}</button>
            <template v-else>
              <button class="bd-btn" type="button" :disabled="merging" @click="back">{{ t('Back') }}</button>
              <button ref="confirmBtn" class="bd-btn is-danger" type="button" :disabled="merging" @click="merge">
                {{ merging ? t('Merging') : t('Merge into #%s', target.number) }}
              </button>
            </template>
          </div>
        </footer>
      </section>
    </div>
  </Teleport>
</template>
