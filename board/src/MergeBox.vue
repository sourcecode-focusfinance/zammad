<script setup>
// Merge this ticket into another one. Two steps: pick a target, then confirm,
// because Zammad can't undo a merge.
import { ref, watch } from 'vue'
import * as api from './api.js'
import { t } from './i18n.js'

const props = defineProps({
  ticket: { type: Object, required: true }, // the source ticket
})
const emit = defineEmits(['merged', 'cancel', 'login'])

const query = ref('')
const results = ref([])
const searching = ref(false)
const target = ref(null)
const merging = ref(false)
const error = ref('')
let timer

watch(query, (v) => {
  clearTimeout(timer)
  error.value = ''
  const q = v.trim().replace(/^#/, '')
  if (q.length < 2) { results.value = []; return }
  timer = setTimeout(async () => {
    searching.value = true
    try {
      const list = await api.searchTickets(q)
      results.value = (Array.isArray(list) ? list : list.tickets || []).filter((t) => t.id !== props.ticket.id)
    } catch (e) {
      if (e instanceof api.NotLoggedIn) emit('login')
      results.value = []
    } finally {
      searching.value = false
    }
  }, 250)
})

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
</script>

<template>
  <div class="mb">
    <template v-if="!target">
      <label class="mb-label" for="mb-search">{{ t('Merge #%s into', ticket.number) }}</label>
      <input id="mb-search" v-model="query" class="mb-search" type="search" :placeholder="t('Ticket number or title')" autofocus />
      <ul v-if="results.length" class="mb-results">
        <li v-for="t in results" :key="t.id">
          <button type="button" class="mb-result" @click="target = t">
            <span class="mb-num">#{{ t.number }}</span>
            <span class="mb-title">{{ t.title }}</span>
          </button>
        </li>
      </ul>
      <p v-else-if="searching" class="mb-hint">{{ t('Searching') }}</p>
      <p v-else-if="query.trim().length >= 2" class="mb-hint">{{ t('No other tickets match') }}</p>
      <div class="mb-actions">
        <button class="bd-btn" type="button" @click="emit('cancel')">{{ t('Cancel') }}</button>
      </div>
    </template>

    <template v-else>
      <p class="mb-confirm">
        {{ t('Merge #%s into #%s %s?', ticket.number, target.number, target.title) }}
        {{ t("Its messages move to #%s and this ticket is closed as merged. This can't be undone.", target.number) }}
      </p>
      <p v-if="error" class="mb-error">{{ error }}</p>
      <div class="mb-actions">
        <button class="bd-btn" type="button" :disabled="merging" @click="target = null">{{ t('Back') }}</button>
        <button class="bd-btn is-danger" type="button" :disabled="merging" @click="merge">
          {{ merging ? t('Merging') : t('Merge into #%s', target.number) }}
        </button>
      </div>
    </template>
  </div>
</template>
