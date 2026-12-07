<!-- Export to Word: choose what goes into the document, then follow the export's progress. -->
<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import * as api from './api.js'
import { t } from './i18n.js'
import WordIcon from './WordIcon.vue'
import { DEFAULT_INCLUDE, exportTickets } from './exportWord.js'

const props = defineProps({
  ids: { type: Array, required: true }, // tickets to export, in board order
  stateNames: { type: Object, default: () => ({}) },
  groupNames: { type: Object, default: () => ({}) },
  heading: { type: String, default: '' }, // e.g. the ticket's number and title
})
const emit = defineEmits(['close', 'done', 'login'])

const STORE = 'board-export'
const OPTIONS = [
  { key: 'number', label: 'Ticket number, linked to Zammad' },
  { key: 'state', label: 'State' },
  { key: 'owner', label: 'Owner' },
  { key: 'group', label: 'Group' },
  { key: 'comments', label: 'Comments' },
  { key: 'authors', label: 'Who wrote each comment, and when', under: 'comments' },
  { key: 'images', label: 'Images in comments', under: 'comments' },
  { key: 'checklist', label: 'Checklist, as the requirements' },
  { key: 'linked', label: 'Linked tickets, as sub-chapters' },
]

const saved = (() => {
  try { return JSON.parse(localStorage.getItem(STORE)) || {} } catch { return {} }
})()
const include = ref({ ...DEFAULT_INCLUDE, ...(saved.include || {}) })
const title = ref(saved.title || '')
watch([include, title], () => localStorage.setItem(STORE, JSON.stringify({ include: include.value, title: title.value })), { deep: true })

const single = computed(() => props.ids.length === 1)
const progress = ref(null) // { step, done, total, pct } while exporting
const error = ref('')

const stepLabel = computed(() => {
  const p = progress.value
  if (!p) return ''
  if (p.step === 'tickets') return t('Loading tickets: %s of %s', p.done, p.total)
  if (p.step === 'images') return t('Adding images: %s of %s', p.done, p.total)
  return t('Writing the document…')
})

async function run() {
  if (progress.value) return
  error.value = ''
  progress.value = { step: 'tickets', done: 0, total: props.ids.length, pct: 0 }
  try {
    const n = await exportTickets(props.ids, {
      stateNames: props.stateNames,
      groupNames: props.groupNames,
      title: single.value ? '' : title.value.trim(),
      include: include.value,
      onProgress: (p) => (progress.value = p),
    })
    emit('done', n)
  } catch (e) {
    if (e instanceof api.NotLoggedIn) emit('login')
    else error.value = t('Export failed: %s', e.message)
  } finally {
    progress.value = null
  }
}

function close() {
  if (!progress.value) emit('close')
}
function onKeydown(e) {
  if (e.key === 'Escape') { e.stopPropagation(); close() }
  else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run() }
}

const modal = ref(null)
onMounted(async () => {
  await nextTick()
  modal.value?.querySelector('.xd-export')?.focus()
})
</script>

<template>
  <Teleport to="body">
    <div class="tp-layer lm-layer" @keydown="onKeydown">
      <div class="tp-scrim" @click="close"></div>
      <section ref="modal" class="lm xd-modal" role="dialog" aria-modal="true" aria-labelledby="xd-heading">
        <header class="lm-head">
          <h2 id="xd-heading" class="lm-heading xd-heading">
            <WordIcon :size="18" />
            {{ single ? t('Export %s to Word', heading) : t('Export %s tickets to Word', ids.length) }}
          </h2>
          <button type="button" class="tp-iconbtn" :aria-label="t('Close')" :disabled="!!progress" @click="close">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </button>
        </header>

        <div class="xd-body">
          <label v-if="!single" class="xd-title">
            <span class="xd-legend">{{ t('Document title') }}</span>
            <input v-model="title" class="xd-input" type="text" :placeholder="t('Requirements')" :disabled="!!progress" />
          </label>

          <fieldset class="xd-field" :disabled="!!progress">
            <legend class="xd-legend">{{ t('Include') }}</legend>
            <label
              v-for="o in OPTIONS"
              :key="o.key"
              class="xd-check"
              :class="{ 'is-under': o.under, 'is-off': o.under && !include[o.under] }"
            >
              <input v-model="include[o.key]" type="checkbox" :disabled="o.under && !include[o.under]" />
              <span>{{ t(o.label) }}</span>
            </label>
          </fieldset>
          <p class="xd-note">{{ single ? t('Linked tickets follow the order of the Linked tab.') : t('Tickets follow the order of the board; linked tickets the order of their Linked tab.') }}</p>
        </div>

        <footer class="lm-foot">
          <div v-if="progress" class="xd-progress" role="status" aria-live="polite">
            <span class="xd-step">{{ stepLabel }}</span>
            <span class="xd-bar" role="progressbar" :aria-valuenow="Math.round(progress.pct)" aria-valuemin="0" aria-valuemax="100">
              <span class="xd-fill" :style="{ width: `${progress.pct}%` }"></span>
            </span>
          </div>
          <span v-else-if="error" class="xd-error" role="alert">{{ error }}</span>
          <span v-else class="lm-keys">{{ t('Esc to close') }}</span>
          <div class="lm-foot-btns">
            <button type="button" class="bd-btn" :disabled="!!progress" @click="close">{{ t('Cancel') }}</button>
            <button type="button" class="bd-btn is-primary xd-export" :disabled="!!progress" @click="run">{{ t('Export') }}</button>
          </div>
        </footer>
      </section>
    </div>
  </Teleport>
</template>
