<!-- Word-style document icon: blue page bands behind a dark-blue "W" tile. -->
<script setup>
defineProps({ size: { type: [Number, String], default: 16 } })
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" aria-hidden="true" class="word-icon">
    <clipPath id="word-icon-page"><rect x="6" y="2" width="16" height="20" rx="2" /></clipPath>
    <g clip-path="url(#word-icon-page)">
      <rect x="6" y="2" width="16" height="5" fill="#41A5EE" />
      <rect x="6" y="7" width="16" height="5" fill="#2B7CD3" />
      <rect x="6" y="12" width="16" height="5" fill="#185ABD" />
      <rect x="6" y="17" width="16" height="5" fill="#103F91" />
    </g>
    <rect x="2" y="6" width="12" height="12" rx="2" fill="#185ABD" />
    <path d="M4.6 9l1.3 6 2.1-4.4 2.1 4.4 1.3-6" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</template>
