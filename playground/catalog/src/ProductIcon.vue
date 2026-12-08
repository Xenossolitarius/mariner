<script setup lang="ts">
// A product's line drawing (inline SVG: the page loads no images), in the text colour; an anchor for any other id
defineProps<{ id: string }>()
</script>

<template>
  <svg
    viewBox="0 0 48 48"
    fill="none"
    stroke="currentColor"
    stroke-width="2.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <template v-if="id === 'compass'">
      <circle cx="24" cy="24" r="18" />
      <path d="M24 11l4.5 13L24 37l-4.5-13z" />
      <circle cx="24" cy="24" r="1.5" />
    </template>
    <template v-else-if="id === 'spyglass'">
      <path d="M6 33l8-5 3 5-8 5zM16.5 26.5l9-5.5 3.5 5.5-9 5.5zM28 19.5l11-7 4 6.5-11 7z" />
    </template>
    <template v-else-if="id === 'lantern'">
      <path d="M20 12V9a4 4 0 0 1 8 0v3M17 12h14M18 16h12l2 20H16zM14 36h20M24 21v9" />
    </template>
    <template v-else-if="id === 'sextant'">
      <path d="M24 7L12 37a26 26 0 0 0 24 0z" />
      <path d="M24 7l4 24M17 25h14" />
    </template>
    <template v-else-if="id === 'bell'">
      <path d="M24 7v4M15 33V22a9 9 0 0 1 18 0v11l3 4H12z" />
      <circle cx="24" cy="40" r="2.5" />
    </template>
    <template v-else-if="id === 'chart'">
      <path d="M8 12l10-4 12 4 10-4v28l-10 4-12-4-10 4zM18 8v28M30 12v28" />
    </template>
    <template v-else>
      <circle cx="24" cy="10" r="3.5" />
      <path d="M24 13.5V40M15 20h18M9 28a15 15 0 0 0 30 0M9 28l-2 3M39 28l2 3" />
    </template>
  </svg>
</template>
