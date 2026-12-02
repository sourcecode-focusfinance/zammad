<script setup>
// Board filter: show tickets from some groups only.
// groups: [{ id, name }] (name is Zammad's path, "Support::IT")
// counts: { groupId: n } tickets per group under the other filters
// modelValue: array of chosen group ids; empty = all groups.
// A chosen group also covers its subgroups.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { groupParts } from './format.js'
import { t } from './i18n.js'

const props = defineProps({
  groups: { type: Array, default: () => [] },
  counts: { type: Object, default: () => ({}) },
  modelValue: { type: Array, default: () => [] },
})
const emit = defineEmits(['update:modelValue'])

const open = ref(false)
const query = ref('')
const active = ref(0)
const root = ref(null)
const input = ref(null)

const chosen = computed(() => new Set(props.modelValue))
const options = computed(() =>
  props.groups
    .map((g) => ({ id: g.id, ...groupParts(g.name), n: props.counts[g.id] || 0 }))
    .sort((a, b) => a.path.localeCompare(b.path)),
)
const searching = computed(() => query.value.trim().length > 0)
const shown = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? options.value.filter((o) => o.path.toLowerCase().includes(q)) : options.value
})

// Every chosen name on the button; it grows to fit them (up to the middle).
const picked = computed(() => options.value.filter((o) => chosen.value.has(o.id)))
const buttonNames = computed(() => picked.value.map((o) => o.last).join(', ') || t('All groups'))

// The button grows with the names but never past the middle of the screen.
const maxWidth = ref(null)
function fit() {
  if (!root.value) return
  const left = root.value.getBoundingClientRect().left
  maxWidth.value = Math.max(140, Math.round(window.innerWidth / 2 - left))
}
onMounted(() => {
  fit()
  window.addEventListener('resize', fit)
})
const buttonTitle = computed(() =>
  props.modelValue.length
    ? options.value.filter((o) => chosen.value.has(o.id)).map((o) => o.path).join(', ')
    : t('Show tickets from some groups only'),
)

function onOutside(e) {
  if (root.value && !root.value.contains(e.target)) close()
}
async function toggle() {
  if (open.value) return close()
  open.value = true
  query.value = ''
  active.value = 0
  document.addEventListener('mousedown', onOutside)
  await nextTick()
  input.value?.focus()
}
function close() {
  open.value = false
  document.removeEventListener('mousedown', onOutside)
}
onBeforeUnmount(() => {
  close()
  window.removeEventListener('resize', fit)
})

function flip(id) {
  const next = new Set(chosen.value)
  next.has(id) ? next.delete(id) : next.add(id)
  emit('update:modelValue', [...next])
}
function only(id) {
  emit('update:modelValue', [id])
}
function clear() {
  emit('update:modelValue', [])
}
function onKey(e) {
  const n = shown.value.length
  if (e.key === 'ArrowDown') { active.value = n ? (active.value + 1) % n : 0; e.preventDefault() }
  else if (e.key === 'ArrowUp') { active.value = n ? (active.value - 1 + n) % n : 0; e.preventDefault() }
  else if (e.key === 'Enter') { const o = shown.value[active.value]; if (o) flip(o.id); e.preventDefault() }
  else if (e.key === 'Escape') { close(); e.stopPropagation() }
}
</script>

<template>
  <div ref="root" class="gf bd-seg" :style="maxWidth ? { maxWidth: `${maxWidth}px` } : undefined">
    <button
      class="gf-btn bd-seg-btn"
      :class="{ 'is-on': modelValue.length }"
      type="button"
      :aria-expanded="open"
      aria-haspopup="listbox"
      :title="buttonTitle"
      @click="toggle"
    >
      <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      <span class="gf-label">{{ buttonNames }}</span>
      <svg v-if="!modelValue.length" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
    <button v-if="modelValue.length" class="gf-clear bd-seg-btn" type="button" :title="t('Show all groups')" :aria-label="t('Show all groups')" @click="clear">
      <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
    </button>

    <div v-if="open" class="gf-pop" @keydown="onKey">
      <input
        v-if="options.length > 6"
        ref="input"
        v-model="query"
        class="op-search"
        type="search"
        :placeholder="t('Find a group')"
        :aria-label="t('Find a group')"
        @input="active = 0"
      />
      <ul class="gf-list" role="listbox" aria-multiselectable="true" :aria-label="t('Groups')" :tabindex="options.length > 6 ? -1 : 0">
        <li
          v-for="(o, i) in shown"
          :key="o.id"
          role="option"
          :aria-selected="chosen.has(o.id)"
          class="gf-opt"
          :class="{ 'is-active': i === active, 'is-empty': !o.n }"
          :style="!searching && o.depth ? { paddingLeft: `${8 + o.depth * 16}px` } : undefined"
          @mouseenter="active = i"
          @click="flip(o.id)"
        >
          <span class="gf-box" :class="{ 'is-checked': chosen.has(o.id) }" aria-hidden="true">
            <svg v-if="chosen.has(o.id)" viewBox="0 0 24 24" width="11" height="11"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </span>
          <span class="gf-name" :title="o.path">
            {{ o.last }}<span v-if="searching && o.parent" class="op-parent">{{ o.parent }}</span>
          </span>
          <button class="gf-only" type="button" :title="t('Show only %s', o.path)" @click.stop="only(o.id)">{{ t('Only') }}</button>
          <span class="gf-n">{{ o.n }}</span>
        </li>
        <li v-if="!shown.length" class="op-empty">{{ t('No group matches') }}</li>
      </ul>
      <div class="gf-foot">
        <span>{{ modelValue.length ? t('%s of %s groups', modelValue.length, options.length) : t('All groups shown') }}</span>
        <button v-if="modelValue.length" type="button" class="gf-reset" @click="clear">{{ t('Show all') }}</button>
      </div>
    </div>
  </div>
</template>
