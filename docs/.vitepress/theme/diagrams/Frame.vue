<script setup lang="ts">
import type { TileState } from './apps'
import PageSketch from './PageSketch.vue'

/** One moment of a `Film`: the page as it looks then, and what happened */
defineProps<{ text: string; header?: TileState; catalog?: TileState; orders?: TileState }>()
</script>

<template>
  <li class="m-frame">
    <slot><PageSketch :header="header" :catalog="catalog" :orders="orders" /></slot>
    <p>{{ text }}</p>
  </li>
</template>

<style>
.m-canvas .m-frame {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
}

.m-frame > p {
  color: var(--vp-c-text-2);
}

@container (max-width: 520px) {
  .m-canvas .m-frame {
    display: grid;
    grid-template-columns: minmax(0, 10fr) minmax(0, 9fr);
    align-items: center;
    gap: 12px;
  }
}
</style>
