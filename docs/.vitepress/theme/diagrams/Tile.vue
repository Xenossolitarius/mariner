<script setup lang="ts">
import { type AppName, FRAMEWORKS, type TileState } from './apps'

/** One app on a page, as the visitor sees it at that moment */
withDefaults(defineProps<{ app: AppName; state?: TileState; framework?: string; lines?: number }>(), {
  state: 'live',
  lines: 2,
})
</script>

<template>
  <div class="m-tile" :class="[app, state]">
    <template v-if="state === 'fallback'"><span class="wait">Loading…</span></template>
    <template v-else-if="state !== 'none'">
      <span class="name"><b>{{ app }}</b><span class="framework">{{ framework ?? FRAMEWORKS[app] }}</span></span>
      <span v-if="state === 'failed'" class="wait">Try again later</span>
      <slot v-else
        ><span v-if="app !== 'header'" class="lines"
          ><i v-for="n in lines" :key="n" /><u v-if="state === 'live'" /><u v-else class="idle" /></span
      ></slot>
    </template>
  </div>
</template>

<style>
.m-tile {
  --fg: var(--m-yours);
  --line: var(--m-yours-line);
  --bg: var(--m-yours-bg);
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  min-height: 28px;
  border: 1.5px solid var(--line);
  border-radius: 6px;
  padding: 5px 7px;
  background: var(--bg);
  line-height: 1.3;
  font-size: 12px;
  color: var(--fg);
}

.m-tile.header {
  --fg: var(--m-header);
  --line: var(--m-header-line);
  --bg: var(--m-header-bg);
}

.m-tile.catalog {
  --fg: var(--m-catalog);
  --line: var(--m-catalog-line);
  --bg: var(--m-catalog-bg);
}

.m-tile.orders {
  --fg: var(--m-orders);
  --line: var(--m-orders-line);
  --bg: var(--m-orders-bg);
}

.m-tile.help {
  --fg: var(--m-help);
  --line: var(--m-help-line);
  --bg: var(--m-help-bg);
}

.m-tile.none {
  border-color: transparent;
  background: none;
}

.m-tile.fallback,
.m-tile.failed {
  border-color: var(--vp-c-text-3);
  border-style: dashed;
  background: none;
  color: var(--vp-c-text-2);
}

/* The HTML is there, the app is not: its outline without its fill */
.m-tile.html {
  background: none;
}

.m-tile .name {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0 6px;
}

.m-tile .name b {
  font-weight: 600;
}

.m-tile .framework {
  font-size: 11px;
  opacity: 0.85;
}

.m-tile .wait {
  margin: auto;
  font-size: 11px;
}

.m-tile .lines {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.m-tile .lines i {
  width: 88%;
  height: 4px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0.35;
}

.m-tile .lines i:nth-child(even) {
  width: 62%;
}

.m-tile .lines u {
  width: 34px;
  height: 11px;
  border-radius: 6px;
  background: currentColor;
}

.m-tile .lines u.idle {
  border: 1.5px solid currentColor;
  background: none;
  opacity: 0.6;
}
</style>
