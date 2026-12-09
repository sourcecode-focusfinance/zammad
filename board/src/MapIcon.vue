<!-- "Relation map": a curvy zigzag line with a ball at each end. -->
<script setup>
defineProps({ size: { type: [Number, String], default: 16 } })
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" aria-hidden="true" class="map-icon">
    <path d="M5 18.5c3 0 2.2-4.6 5.2-4.6s1.6 2.6 4 1.6S13.8 6 19 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
    <circle cx="5" cy="18.5" r="2.5" fill="currentColor" />
    <circle cx="19" cy="5.5" r="2.5" fill="currentColor" />
  </svg>
</template>
