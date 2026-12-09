<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useCargo } from 'mariner-fe/navigator'
import TideChart from './TideChart.vue'
import wave from './wave.svg'
import { formatHeight, formatTime, nextTide, ofTheDay, type PortId, type TidesCargo, type Unit } from './tides'

const props = defineProps<{ port?: PortId }>()

// The page view's cargo, in a component: on the server the render's (runRender), in the browser the page's embedded
// copy. The same value on both sides, so the HTML matches
const cargo = useCargo<TidesCargo | null>()

const selected = ref<PortId>(props.port ?? 'brest')
watch(
  () => props.port,
  (port) => {
    if (port) selected.value = port
  },
)
const unit = ref<Unit>('m')

// The browser's clock starts once the app is live: the server's HTML and the browser's first render (the hydration)
// use the time the cargo was issued, which both have
const now = ref<number | null>(null)
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  now.value = Date.now()
  timer = setInterval(() => (now.value = Date.now()), 30_000)
})
onBeforeUnmount(() => clearInterval(timer))

const port = computed(() => cargo?.ports.find((one) => one.id === selected.value) ?? cargo?.ports[0])
const day = computed(() => (port.value && cargo ? ofTheDay(port.value.tides, cargo.dayStart) : []))
const next = computed(() => port.value && cargo && nextTide(port.value.tides, now.value ?? cargo.issued))
</script>

<template>
  <article class="tides" :data-live="now !== null">
    <header class="head">
      <img class="mark" :src="wave" alt="" width="44" height="44" />
      <div class="title">
        <p class="eyebrow">Tide table<template v-if="cargo"> · {{ cargo.day }}</template></p>
        <h2>{{ port?.name ?? 'No tides' }}</h2>
      </div>
      <span class="status" data-testid="tides-status">{{ now === null ? 'Static HTML' : 'Interactive' }}</span>
    </header>

    <p v-if="!cargo || !port" class="empty">No tide data: the cargo did not run.</p>
    <template v-else>
      <div class="controls">
        <div class="ports" role="group" aria-label="Port">
          <button
            v-for="one in cargo.ports"
            :key="one.id"
            type="button"
            :aria-pressed="one.id === selected"
            @click="selected = one.id"
          >
            {{ one.name }}
          </button>
        </div>
        <div class="units" role="group" aria-label="Unit">
          <button type="button" :aria-pressed="unit === 'm'" @click="unit = 'm'">m</button>
          <button type="button" :aria-pressed="unit === 'ft'" @click="unit = 'ft'">ft</button>
        </div>
      </div>

      <TideChart :tides="port.tides" :day-start="cargo.dayStart" :now="now" :label="`Tide curve at ${port.name}`" />

      <ol class="extremes">
        <li v-for="tide in day" :key="tide.at" :class="[tide.kind, { next: tide === next }]">
          <span class="kind">{{ tide.kind === 'high' ? '▲ High water' : '▼ Low water' }}</span>
          <time>{{ formatTime(tide.at) }}</time>
          <span class="height">{{ formatHeight(tide.height, unit) }}</span>
          <span v-if="tide === next" class="badge">next</span>
        </li>
      </ol>

      <footer class="foot">
        <span>Issued {{ formatTime(cargo.issued) }} · cargo run {{ cargo.run }}</span>
        <span>Illustrative, not for navigation</span>
      </footer>
    </template>
  </article>
</template>

<style scoped>
.tides {
  --ink: #0b2a3c;
  --sea: #1f6f8b;
  --muted: #5b7280;
  --line: rgb(11 42 60 / 12%);
  box-sizing: border-box;
  max-width: 40rem;
  padding: 1.25rem 1.5rem 1rem;
  border: 1px solid var(--line);
  border-radius: 1rem;
  background: linear-gradient(180deg, #f3f9fb 0%, #fff 55%);
  box-shadow: 0 10px 30px -18px rgb(11 42 60 / 45%);
  color: var(--ink);
  font:
    15px/1.45 system-ui,
    -apple-system,
    'Segoe UI',
    sans-serif;
}
.head {
  display: flex;
  gap: 0.875rem;
  align-items: center;
}
.mark {
  flex: none;
}
.title {
  flex: 1;
  min-width: 0;
}
.eyebrow {
  margin: 0;
  color: var(--sea);
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
h2 {
  margin: 0;
  font-size: 1.5rem;
  line-height: 1.2;
}
.status {
  padding: 0.25rem 0.625rem;
  border-radius: 999px;
  background: #eef1f3;
  color: var(--muted);
  font-size: 0.75rem;
  font-weight: 600;
  white-space: nowrap;
}
.tides[data-live='true'] .status {
  background: #dff3e8;
  color: #1d6b45;
}
.controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  justify-content: space-between;
  margin: 1rem 0 0.5rem;
}
.ports,
.units {
  display: inline-flex;
  padding: 0.1875rem;
  border-radius: 0.625rem;
  background: #e9f1f4;
}
button {
  padding: 0.3125rem 0.75rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--ink);
  font: inherit;
  font-size: 0.875rem;
  cursor: pointer;
}
button[aria-pressed='true'] {
  background: #fff;
  box-shadow: 0 1px 3px rgb(11 42 60 / 20%);
  font-weight: 600;
}
button:focus-visible {
  outline: 2px solid var(--sea);
  outline-offset: 1px;
}
.extremes {
  display: grid;
  gap: 0.25rem;
  margin: 0.75rem 0 0;
  padding: 0;
  list-style: none;
}
.extremes li {
  display: grid;
  grid-template-columns: 1fr auto 5rem 3rem;
  gap: 0.75rem;
  align-items: center;
  padding: 0.375rem 0.625rem;
  border-radius: 0.5rem;
  font-variant-numeric: tabular-nums;
}
.extremes li.next {
  background: #fdf3e1;
}
.kind {
  font-weight: 500;
}
.low .kind {
  color: #8a6a1f;
}
.height {
  text-align: right;
}
.badge {
  justify-self: end;
  padding: 0 0.375rem;
  border-radius: 0.25rem;
  background: #c9a24d;
  color: #fff;
  font-size: 0.6875rem;
  font-weight: 700;
  text-transform: uppercase;
}
.foot {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1rem;
  justify-content: space-between;
  margin-top: 0.875rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--line);
  color: var(--muted);
  font-size: 0.75rem;
}
.empty {
  color: var(--muted);
}
</style>
