<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AppName } from './apps'
import Diagram from './Diagram.vue'
import PageSketch from './PageSketch.vue'
import Tile from './Tile.vue'

/** One address for three routers: a link, and Back, show another app's page without a reload */
const ROUTES: { url: string; app: AppName; router: string; shows: string }[] = [
  { url: '/', app: 'catalog', router: 'vue-router', shows: 'All products' },
  { url: '/catalog/compass', app: 'catalog', router: 'vue-router', shows: 'Compass, €24' },
  { url: '/orders/2', app: 'orders', router: 'React Router', shows: 'Order 2, on its way' },
  { url: '/help/returns', app: 'help', router: 'Helm’s own table', shows: 'How to return a lamp' },
]
const APPS: AppName[] = ['catalog', 'orders', 'help']

const history = ref([0])
const at = ref(0)
const route = computed(() => ROUTES[history.value[at.value]])

const go = (index: number) => {
  if (history.value[at.value] === index) return
  history.value = [...history.value.slice(0, at.value + 1), index]
  at.value = history.value.length - 1
}
</script>

<template>
  <Diagram
    live
    label="A page with one address. Catalog uses vue-router, orders React Router and help Helm’s own table; the app whose route matches the address shows its page, the others show nothing"
  >
    <div class="m-helm">
      <nav aria-label="Links in the sketch">
        <button
          v-for="({ url, app }, index) of ROUTES"
          :key="url"
          type="button"
          :class="[app, { here: route.url === url }]"
          @click="go(index)"
        >
          {{ url }}
        </button>
      </nav>
      <PageSketch>
        <div class="address">
          <button type="button" :disabled="!at" aria-label="Back" @click="at--">←</button>
          <button type="button" :disabled="at === history.length - 1" aria-label="Forward" @click="at++">→</button>
          <code aria-live="polite">shop.example.com{{ route.url }}</code>
        </div>
        <div class="apps">
          <Tile
            v-for="app of APPS"
            :key="app"
            :app="app"
            :framework="ROUTES.find((entry) => entry.app === app)!.router"
            :class="{ away: route.app !== app }"
          >
            <span>{{ route.app === app ? route.shows : 'shows nothing' }}</span>
          </Tile>
        </div>
      </PageSketch>
    </div>
    <template #caption>Follow a link, then press Back: one history for the three routers.</template>
  </Diagram>
</template>

<style>
.m-helm {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.m-helm nav {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.m-helm nav button {
  border: 1.5px solid var(--m-yours-line);
  border-radius: 99px;
  padding: 3px 12px;
  background: var(--m-yours-bg);
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
}

.m-helm nav button.here {
  border-color: var(--m-mariner);
  background: var(--m-mariner-bg);
  color: var(--m-mariner);
}

.m-helm .address {
  display: flex;
  align-items: center;
  gap: 4px;
}

.m-helm .address button {
  width: 28px;
  border-radius: 6px;
  font-size: 16px;
}

.m-helm .address button:hover:not(:disabled) {
  background: var(--m-mariner-bg);
}

.m-helm .address button:disabled {
  color: var(--vp-c-text-3);
}

.m-helm .address code {
  flex: 1;
  margin-left: 4px;
  border-radius: 99px;
  padding: 4px 14px;
  background: var(--m-mariner-bg);
  color: var(--m-mariner);
}

.m-helm .m-page .apps {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.m-helm .m-tile {
  min-height: 74px;
  font-size: 13px;
  transition: opacity 0.2s;
}

.m-helm .m-tile.away {
  border-style: dashed;
  background: none;
  opacity: 0.65;
}

@container (max-width: 520px) {
  .m-helm .m-page .apps {
    grid-template-columns: minmax(0, 1fr);
  }

  .m-helm .m-page .apps > .m-tile {
    min-height: 0;
  }
}
</style>
