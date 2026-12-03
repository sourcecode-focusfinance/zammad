<script setup>
// Tags: remove with ×, add by typing (suggestions come from existing Zammad tags).
import { nextTick, ref, watch } from 'vue'
import * as api from './api.js'
import { t } from './i18n.js'

const props = defineProps({
  tags: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
})
const emit = defineEmits(['add', 'remove'])

const text = ref('')
const adding = ref(false)
const input = ref(null)
async function startAdding() {
  adding.value = true
  await nextTick()
  input.value?.focus()
}
const suggestions = ref([])
const active = ref(-1)
let timer

watch(text, (v) => {
  clearTimeout(timer)
  active.value = -1
  const term = v.trim()
  if (!term) { suggestions.value = []; return }
  timer = setTimeout(async () => {
    try {
      const res = await api.searchTags(term)
      suggestions.value = res.map((t) => t.value).filter((t) => !props.tags.includes(t)).slice(0, 6)
    } catch {
      suggestions.value = []
    }
  }, 180)
})

function add(value) {
  const tag = (value ?? text.value).trim()
  if (!tag || props.tags.includes(tag)) { text.value = ''; return }
  emit('add', tag)
  text.value = ''
  suggestions.value = []
}
function onBlur() {
  setTimeout(() => {
    suggestions.value = []
    if (!text.value.trim()) adding.value = false
  }, 150)
}
function onKey(e) {
  if (e.key === 'ArrowDown' && suggestions.value.length) { active.value = (active.value + 1) % suggestions.value.length; e.preventDefault() }
  else if (e.key === 'ArrowUp' && suggestions.value.length) { active.value = Math.max(active.value - 1, 0); e.preventDefault() }
  else if (e.key === 'Enter' || e.key === ',') { add(active.value >= 0 ? suggestions.value[active.value] : undefined); e.preventDefault() }
  else if (e.key === 'Escape') { suggestions.value = []; text.value = ''; adding.value = false; e.stopPropagation() }
}
</script>

<template>
  <ul class="te">
    <li v-for="tag in tags" :key="tag" class="te-tag">
      {{ tag }}
      <button type="button" class="te-x" :aria-label="t('Remove tag %s', tag)" :disabled="busy" @click="emit('remove', tag)">
        <svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>
      </button>
    </li>
    <li class="te-add">
      <button v-if="!adding" type="button" class="te-add-btn" :disabled="busy" @click="startAdding">+ {{ t('Add tag') }}</button>
      <div v-else class="te-input">
        <input
          ref="input"
          v-model="text"
          type="text"
          :placeholder="t('Tag name')"
          :aria-label="t('New tag')"
          :disabled="busy"
          @keydown="onKey"
          @blur="onBlur"
        />
        <ul v-if="suggestions.length" class="te-suggest" role="listbox">
          <li
            v-for="(s, i) in suggestions"
            :key="s"
            role="option"
            :aria-selected="i === active"
            :class="{ 'is-active': i === active }"
            @mousedown.prevent="add(s)"
          >{{ s }}</li>
        </ul>
      </div>
    </li>
  </ul>
</template>
