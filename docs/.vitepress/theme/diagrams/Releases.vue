<script setup lang="ts">
import { computed, ref } from 'vue'
import Diagram from './Diagram.vue'

/** An app's kept releases, which one is live, and who gets which when some visitors try the next one */
const RELEASES = ['v1', 'v2', 'v3']
const VISITORS = 20

const state = ref<{ live: string; canary?: string; command: string }>({
  live: 'v2',
  command: 'sail promote catalog v2',
})

const STEPS = [
  { text: 'Try v3 on 20%', live: 'v2', canary: 'v3', command: 'sail promote catalog v3 --canary 20' },
  { text: 'Give v3 to everyone', live: 'v3', command: 'sail promote catalog v3' },
  { text: 'Roll back to v2', live: 'v2', command: 'sail rollback catalog v2' },
]

const sides = computed(() =>
  Array.from({ length: VISITORS }, (_, i) =>
    state.value.canary && i % 5 === 2 ? state.value.canary : state.value.live,
  ),
)
</script>

<template>
  <Diagram
    live
    label="Three kept releases of one app, the live one marked, and twenty visitors colored by the release they run"
  >
    <div class="m-releases">
      <div class="steps">
        <button v-for="step of STEPS" :key="step.text" type="button" @click="state = step">{{ step.text }}</button>
      </div>
      <p class="command"><code>{{ state.command }}</code></p>
      <div class="kept">
        <div
          v-for="id of RELEASES"
          :key="id"
          class="release"
          :class="[id, { on: id === state.live, some: id === state.canary }]"
        >
          <b>{{ id }}</b>
          <span>{{ id === state.live ? 'live' : id === state.canary ? '20% of visitors' : 'kept' }}</span>
        </div>
      </div>
      <div class="visitors" aria-live="polite">
        <span class="count"
          >{{ sides.filter((id) => id === state.live).length }} of {{ VISITORS }} visitors run {{ state.live }}</span
        >
        <i v-for="(id, i) of sides" :key="i" :class="id" />
      </div>
    </div>
    <template #caption>Nothing is built again: each command changes which files the app’s address gives.</template>
  </Diagram>
</template>

<style>
.m-releases {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.m-releases .steps {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.m-releases .steps button {
  border: 1.5px solid var(--m-mariner);
  border-radius: 99px;
  padding: 3px 14px;
  font-weight: 600;
  color: var(--m-mariner);
}

.m-releases .steps button:hover,
.m-releases .steps button:focus-visible {
  background: var(--m-mariner-bg);
}

.m-releases .command code {
  font-size: 13px;
}

.m-releases .kept {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.m-releases .release {
  display: flex;
  flex-direction: column;
  border: 1.5px solid var(--m-yours-line);
  border-radius: 8px;
  padding: 8px 12px;
  background: var(--m-yours-bg);
  color: var(--vp-c-text-2);
}

.m-releases .v1 {
  --fg: var(--m-yours);
  --bg: var(--m-yours-bg);
}

.m-releases .v2 {
  --fg: var(--m-catalog);
  --bg: var(--m-catalog-bg);
}

.m-releases .v3 {
  --fg: var(--m-orders);
  --bg: var(--m-orders-bg);
}

.m-releases .release.on,
.m-releases .release.some {
  border-color: var(--fg);
  color: var(--fg);
}

.m-releases .release.on {
  background: var(--bg);
}

.m-releases .release.some {
  border-style: dashed;
}

.m-releases .visitors {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.m-releases .visitors .count {
  width: 100%;
  color: var(--vp-c-text-2);
}

.m-releases .visitors i {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--fg);
}
</style>
