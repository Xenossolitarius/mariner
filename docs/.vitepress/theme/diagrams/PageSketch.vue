<script setup lang="ts">
import type { TileState } from './apps'
import Tile from './Tile.vue'

/** A small browser window with the three apps on its page, each in its own state */
withDefaults(
  defineProps<{ url?: string; header?: TileState; catalog?: TileState; orders?: TileState; title?: string }>(),
  { header: 'live', catalog: 'live', orders: 'live' },
)
</script>

<template>
  <div class="m-page">
    <div class="bar"><i /><i /><i /><span v-if="url">{{ url }}</span></div>
    <div class="body">
      <slot>
        <Tile app="header" :state="header" />
        <div class="apps">
          <Tile app="catalog" :state="catalog" :lines="3" />
          <Tile app="orders" :state="orders" :lines="1" />
        </div>
      </slot>
    </div>
  </div>
</template>

<style>
.m-page {
  min-width: 0;
  overflow: hidden;
  border: 1.5px solid var(--m-yours-line);
  border-radius: 8px;
  background: var(--vp-c-bg);
}

.m-page > .bar {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 18px;
  border-bottom: 1.5px solid var(--m-yours-line);
  padding: 3px 7px;
}

.m-page > .bar i {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--m-yours-line);
}

.m-page > .bar span {
  overflow: hidden;
  margin-left: 6px;
  font-family: var(--vp-font-family-mono);
  font-size: 11px;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--vp-c-text-2);
}

.m-page > .body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px;
}

.m-page .apps {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  gap: 6px;
}

.m-page .apps > .m-tile {
  min-height: 78px;
}
</style>
