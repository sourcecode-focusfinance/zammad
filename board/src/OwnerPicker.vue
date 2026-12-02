<script setup>
// Owner: searchable list of agents with full access to the ticket's group,
// plus "Assign to me". Zammad uses user 1 for "no owner".
import { computed } from 'vue'
import SearchSelect from './SearchSelect.vue'
import { t } from './i18n.js'

const props = defineProps({
  ownerId: { type: Number, default: 1 },
  groupId: { type: Number, required: true },
  meId: { type: Number, default: null },
  agents: { type: Array, default: () => [] }, // users with group_ids
  disabled: { type: Boolean, default: false },
  meLink: { type: Boolean, default: true }, // false: "you" is simply first in the list
})
const emit = defineEmits(['change'])

const nameOf = (u) => [u.firstname, u.lastname].filter((x) => x && x !== '-').join(' ') || u.email || u.login
const initialsOf = (u) => nameOf(u).split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase()
const canOwn = (u) => (u.group_ids?.[props.groupId] || u.group_ids?.[String(props.groupId)] || []).includes('full')

const eligible = computed(() => props.agents.filter((u) => u.active !== false && canOwn(u)))
const meEligible = computed(() => eligible.value.some((u) => u.id === props.meId))

const options = computed(() => [
  { id: 1, label: t('No owner'), muted: true },
  ...eligible.value
    .slice()
    .sort((a, b) => (a.id === props.meId ? -1 : b.id === props.meId ? 1 : nameOf(a).localeCompare(nameOf(b))))
    .map((u) => ({ id: u.id, label: u.id === props.meId ? t('%s (you)', nameOf(u)) : nameOf(u), initials: initialsOf(u) })),
])

// Show the current owner even if they no longer have access to this group.
const allOptions = computed(() => {
  if (!props.ownerId || props.ownerId === 1 || options.value.some((o) => o.id === props.ownerId)) return options.value
  const u = props.agents.find((a) => a.id === props.ownerId)
  return u ? [...options.value, { id: u.id, label: nameOf(u), initials: initialsOf(u) }] : options.value
})
</script>

<template>
  <SearchSelect
    :value="ownerId || 1"
    :options="allOptions"
    :placeholder="t('No owner')"
    :search-label="t('Search agents')"
    :empty-text="t('No agents in this group match')"
    avatars
    :disabled="disabled"
    @change="emit('change', $event)"
  >
    <button
      v-if="meLink && meEligible && ownerId !== meId"
      class="op-me"
      type="button"
      :disabled="disabled"
      @click="emit('change', meId)"
    >{{ t('Assign to me') }}</button>
  </SearchSelect>
</template>
