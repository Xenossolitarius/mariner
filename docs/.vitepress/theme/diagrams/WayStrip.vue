<script setup lang="ts">
import { computed } from 'vue'
import { type WayId, WAYS } from './ways'

/** One way to use Mariner as three stations: the build, your servers, the browser; filled where the HTML is made */
const props = defineProps<{ way: WayId }>()

const way = computed(() => WAYS[props.way])
const stations = computed(() => [
  { name: 'Build', stops: way.value.build },
  { name: 'Your servers', stops: way.value.server },
  { name: 'Browser', stops: way.value.browser },
])

/** Where the arrows between the stations are: at the one server, or at the one of two they concern */
const hops = computed(() => (way.value.server.length === 1 ? ['50%', '50%'] : [props.way === 5 ? '25%' : '78%', '78%']))
</script>

<template>
  <div class="m-strip">
    <template v-for="(station, i) of stations" :key="station.name">
      <i v-if="i" class="hop" :style="{ '--y': hops[i - 1] }" />
      <div class="station">
        <span class="where">{{ station.name }}</span>
        <template v-for="(stop, n) of station.stops" :key="stop.text">
          <!-- Two servers: the backend asks Mariner and is answered, or its page passes through -->
          <i v-if="n" class="between" :class="{ asks: props.way === 5 }" />
          <div class="stop" :class="{ makes: stop.makes }">
            <b>{{ stop.text }}</b><span v-if="stop.makes">{{ stop.makes }}</span>
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

<style>
.m-strip {
  display: flex;
  align-items: stretch;
  gap: 4px;
  line-height: 1.3;
  font-size: 12px;
}

.m-strip .station {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-width: 0;
}

.m-strip .where {
  padding-bottom: 5px;
  font-size: 11px;
  text-align: center;
  color: var(--vp-c-text-2);
}

.m-strip .stop {
  display: flex;
  flex: 1;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  border: 1.5px solid var(--m-yours-line);
  border-radius: 8px;
  padding: 7px 5px;
  background: var(--m-yours-bg);
  text-align: center;
  overflow-wrap: anywhere;
  color: var(--m-yours);
}

.m-strip .stop b {
  font-weight: 600;
}

.m-strip .stop span {
  font-size: 11px;
}

.m-strip .stop.makes {
  border-color: var(--m-mariner);
  background: var(--m-mariner-bg);
  color: var(--m-mariner);
}

.m-strip .hop {
  position: relative;
  flex: 0 0 14px;
  margin-top: 20px;
}

.m-strip .hop::before {
  content: '';
  position: absolute;
  top: var(--y);
  width: 100%;
  height: 1.5px;
  transform: translateY(-50%);
  background: var(--vp-c-text-3);
}

.m-strip .hop::after,
.m-strip .between::after,
.m-strip .between.asks::before {
  content: '';
  position: absolute;
  top: 50%;
  right: 0;
  width: 6px;
  height: 6px;
  border: solid var(--vp-c-text-3);
  border-width: 1.5px 1.5px 0 0;
  transform: translateY(-50%) rotate(45deg);
}

.m-strip .hop::after {
  top: var(--y);
}

.m-strip .between {
  position: relative;
  flex: none;
  align-self: center;
  width: 1.5px;
  height: 14px;
  background: var(--vp-c-text-3);
}

.m-strip .between::after {
  top: auto;
  bottom: 0;
  right: 50%;
  transform: translateX(50%) rotate(135deg);
}

.m-strip .between.asks::before {
  top: 0;
  right: 50%;
  transform: translateX(50%) rotate(-45deg);
}
</style>
