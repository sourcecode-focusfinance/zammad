<script setup>
// A field that opens a searchable list. Used for Owner and Group.
// options: [{ id, label, parent?, depth?, title?, detail?, search?, initials?, muted? }]
// Groups: with no search the list is a tree (subgroups indented under their parent);
// while searching it is flat and each result shows its parent in small grey text.
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { t } from './i18n.js'

const props = defineProps({
  value: { type: [Number, String], default: null },
  options: { type: Array, default: () => [] },
  placeholder: { type: String, default: '' }, // shown when nothing is chosen
  searchLabel: { type: String, default: '' },
  emptyText: { type: String, default: '' },
  avatars: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['change'])

const open = ref(false)
const query = ref('')
const active = ref(0)
const root = ref(null)
const input = ref(null)

const searching = computed(() => query.value.trim().length > 0)
const current = computed(() => props.options.find((o) => o.id === props.value) || null)

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.options
  return props.options.filter(
    (o) => [o.label, o.parent, o.detail, o.search].some((t) => (t || '').toLowerCase().includes(q)),
  )
})

function onOutside(e) {
  if (root.value && !root.value.contains(e.target)) close()
}
async function toggle() {
  if (props.disabled) return
  if (open.value) return close()
  open.value = true
  query.value = ''
  active.value = Math.max(0, props.options.findIndex((o) => o.id === props.value))
  document.addEventListener('mousedown', onOutside)
  await nextTick()
  input.value?.focus()
}
function close() {
  open.value = false
  document.removeEventListener('mousedown', onOutside)
}
onBeforeUnmount(close)

function pick(o) {
  close()
  if (o.id !== props.value) emit('change', o.id)
}
function onKey(e) {
  const n = filtered.value.length
  if (e.key === 'ArrowDown') { active.value = n ? (active.value + 1) % n : 0; e.preventDefault() }
  else if (e.key === 'ArrowUp') { active.value = n ? (active.value - 1 + n) % n : 0; e.preventDefault() }
  else if (e.key === 'Enter') { const o = filtered.value[active.value]; if (o) pick(o); e.preventDefault() }
  else if (e.key === 'Escape') { close(); e.stopPropagation() }
}
</script>

<template>
  <div ref="root" class="op">
    <button class="op-field" type="button" :disabled="disabled" :aria-expanded="open" aria-haspopup="listbox" @click="toggle">
      <template v-if="avatars">
        <span v-if="current && current.initials" class="op-avatar">{{ current.initials }}</span>
        <span v-else class="op-avatar is-empty"></span>
      </template>
      <span class="op-name" :class="{ 'is-none': !current || current.muted }" :title="current?.title || undefined">
        <span class="op-label">{{ current ? current.label : placeholder || t('None') }}</span>
        <span v-if="current?.parent" class="op-parent">{{ current.parent }}</span>
      </span>
      <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
    <slot />

    <div v-if="open" class="op-pop" @keydown="onKey">
      <input ref="input" v-model="query" class="op-search" type="search" :placeholder="searchLabel || t('Search')" :aria-label="searchLabel || t('Search')" @input="active = 0" />
      <ul class="op-list" role="listbox">
        <li
          v-for="(o, i) in filtered"
          :key="o.id"
          role="option"
          :aria-selected="o.id === value"
          class="op-opt"
          :class="{ 'is-active': i === active, 'is-current': o.id === value }"
          :style="!searching && o.depth ? { paddingLeft: `${8 + o.depth * 16}px` } : undefined"
          @mouseenter="active = i"
          @click="pick(o)"
        >
          <template v-if="avatars">
            <span v-if="o.initials" class="op-avatar">{{ o.initials }}</span>
            <span v-else class="op-avatar is-empty"></span>
          </template>
          <span class="op-name" :class="{ 'is-none': o.muted }" :title="o.title || undefined">
            <span class="op-label">{{ o.label }}</span>
            <span v-if="searching && o.parent" class="op-parent">{{ o.parent }}</span>
          </span>
          <span v-if="o.detail" class="op-detail">{{ o.detail }}</span>
          <svg v-if="o.id === value" class="op-check" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </li>
        <li v-if="!filtered.length" class="op-empty">{{ emptyText || t('Nothing matches') }}</li>
      </ul>
    </div>
  </div>
</template>
