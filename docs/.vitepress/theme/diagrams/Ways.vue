<script setup lang="ts">
import { useData, withBase } from 'vitepress'
import { computed } from 'vue'
import { type WayId, WAYS } from './ways'
import WayStrip from './WayStrip.vue'

/** The six ways side by side, each a card that leads to its section of the Ways page */
const IDS: WayId[] = [1, 2, 3, 4, 5, 6]
const PAGE = '/getting-started/ways-to-use'

const { page } = useData()
const here = computed(() => page.value.relativePath === `${PAGE.slice(1)}.md`)
const link = (id: WayId) => `${here.value ? '' : withBase(`${PAGE}.html`)}#${WAYS[id].anchor}`
</script>

<template>
  <div class="m-ways">
    <a v-for="id of IDS" :key="id" :href="link(id)" class="way">
      <span class="head"><span class="number">{{ id }}</span><span class="title">{{ WAYS[id].title }}</span></span>
      <span class="pick">{{ WAYS[id].pick }}</span>
      <WayStrip :way="id" aria-hidden="true" />
    </a>
  </div>
  <p class="m-ways-key"><i /> Where the app’s first HTML is made</p>
</template>

<style>
.m-ways {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 310px), 1fr));
  gap: 16px;
  margin: 24px 0 12px;
}

.vp-doc .m-ways > .way {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  padding: 16px;
  background: var(--m-surface);
  font-weight: 400;
  text-decoration: none;
  color: var(--vp-c-text-1);
  transition: border-color 0.2s;
}

.vp-doc .m-ways > .way:hover {
  border-color: var(--m-mariner);
}

.m-ways .head {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.m-ways .number {
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--m-mariner);
}

.m-ways .title {
  font-size: 16px;
  font-weight: 600;
}

.m-ways .pick {
  margin: 2px 0 14px 18px;
  line-height: 20px;
  font-size: 14px;
  color: var(--vp-c-text-2);
}

.m-ways .m-strip {
  flex: 1;
}

.vp-doc .m-ways-key {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 24px;
  font-size: 14px;
  color: var(--vp-c-text-2);
}

.m-ways-key > i {
  flex: none;
  width: 22px;
  height: 14px;
  border: 1.5px solid var(--m-mariner);
  border-radius: 4px;
  background: var(--m-mariner-bg);
}
</style>
