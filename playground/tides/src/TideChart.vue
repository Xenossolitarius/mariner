<script setup lang="ts">
import { computed } from 'vue'
import { DAY, heightAt, ofTheDay, type Tide } from './tides'

const props = defineProps<{ tides: Tide[]; dayStart: number; now: number | null; label: string }>()

const W = 600
const H = 170
const TOP = 16
const BOTTOM = 28

const scale = computed(() => {
  const heights = props.tides.map((tide) => tide.height)
  return { min: Math.min(...heights), max: Math.max(...heights) }
})
const x = (at: number) => ((at - props.dayStart) / DAY) * W
const y = (height: number) => {
  const { min, max } = scale.value
  return TOP + (1 - (height - min) / (max - min || 1)) * (H - TOP - BOTTOM)
}
const fixed = (value: number) => value.toFixed(1)

// The curve, a point every quarter of an hour: strings computed from the cargo, the same in the server's HTML and in
// the browser's first render
const line = computed(() => {
  const points: string[] = []
  for (let minute = 0; minute <= 24 * 60; minute += 15) {
    const at = props.dayStart + minute * 60_000
    points.push(`${fixed(x(at))},${fixed(y(heightAt(props.tides, at)))}`)
  }
  return `M${points.join('L')}`
})
const area = computed(() => `${line.value}L${W},${H - BOTTOM}L0,${H - BOTTOM}Z`)
const marks = computed(() =>
  ofTheDay(props.tides, props.dayStart).map((tide) => ({ ...tide, cx: fixed(x(tide.at)), cy: fixed(y(tide.height)) })),
)
const hours = [0, 6, 12, 18, 24].map((hour) => ({
  hour: `${String(hour).padStart(2, '0')}:00`,
  x: fixed((hour / 24) * W),
  anchor: hour === 0 ? 'start' : hour === 24 ? 'end' : 'middle',
}))
// The browser's time, after hydration only: the server has no "now" the browser would agree with
const nowX = computed(() =>
  props.now !== null && props.now >= props.dayStart && props.now < props.dayStart + DAY ? fixed(x(props.now)) : null,
)
</script>

<template>
  <svg class="chart" :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="label">
    <line v-for="tick in hours" :key="tick.hour" class="grid" :x1="tick.x" :x2="tick.x" :y1="TOP" :y2="H - BOTTOM" />
    <path class="area" :d="area" />
    <path class="line" :d="line" />
    <circle v-for="mark in marks" :key="mark.at" :class="mark.kind" :cx="mark.cx" :cy="mark.cy" r="5" />
    <g v-if="nowX" class="now">
      <line :x1="nowX" :x2="nowX" :y1="TOP - 6" :y2="H - BOTTOM" />
      <text :x="nowX" :y="TOP - 8" text-anchor="middle">now</text>
    </g>
    <text
      v-for="tick in hours"
      :key="`label-${tick.hour}`"
      class="hour"
      :x="tick.x"
      :y="H - 8"
      :text-anchor="tick.anchor"
    >
      {{ tick.hour }}
    </text>
  </svg>
</template>

<style scoped>
.chart {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}
.grid {
  stroke: rgb(11 42 60 / 10%);
  stroke-dasharray: 3 5;
}
.area {
  fill: rgb(31 111 139 / 14%);
}
.line {
  fill: none;
  stroke: #1f6f8b;
  stroke-width: 2.5;
  stroke-linejoin: round;
}
.high,
.low {
  stroke: #fff;
  stroke-width: 2;
}
.high {
  fill: #0b2a3c;
}
.low {
  fill: #c9a24d;
}
.hour {
  fill: #5b7280;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.now line {
  stroke: #e4684f;
  stroke-width: 2;
}
.now text {
  fill: #e4684f;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
</style>
