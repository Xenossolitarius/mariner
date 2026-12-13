<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { Inspector, LogEntry } from '../../../../packages/mariner/src/lighthouse'
import Diagram from './Diagram.vue'
import Tile from './Tile.vue'

/** The real Lighthouse, running on the docs page: one beacon, its owner, two other apps and what the log says of it */
type Item = { name: string; price: number }
type Cart = {
  get(): Item[]
  set(items: Item[]): void
  subscribe(listener: (items: Item[]) => void): () => void
  add(item: Item): boolean
  clear(): boolean
}

const items = ref<Item[]>([])
const refused = ref(false)
const log = shallowRef<LogEntry[]>([])
const carts = shallowRef<{ catalog: Cart; orders: Cart }>()
let stop: (() => void)[] = []

const entries = computed(() =>
  log.value
    .filter((entry) => entry.type === 'write' && entry.key === 'cart')
    .slice(-4)
    .reverse(),
)
const total = computed(() => items.value.reduce((sum, { price }) => sum + price, 0))

onMounted(async () => {
  const { forApp, inspect } = await import('../../../../packages/mariner/src/lighthouse')
  const inspector: Inspector = inspect()
  const catalog = forApp('catalog').defineBeacon('cart', {
    initial: [] as Item[],
    owner: 'catalog',
    actions: {
      add: (current: Item[], item: Item) => [...current, item],
      clear: (): Item[] => [],
    },
  }) as unknown as Cart
  carts.value = { catalog, orders: forApp('orders').lighthouse('cart' as string) as unknown as Cart }
  const read = () => (log.value = inspector.log())
  read()
  stop = [carts.value.orders.subscribe((now) => (items.value = now)), inspector.subscribe(read)]
})
onBeforeUnmount(() => {
  for (const end of stop) end()
})

const run = (change: () => void) => {
  refused.value = false
  change()
}
const writeDirectly = () => {
  try {
    carts.value?.orders.set([])
  } catch {
    // In development Lighthouse throws at the app that wrote; in production it reports a mariner:error
  }
  refused.value = true
}
</script>

<template>
  <Diagram live label="Three apps that share one beacon, the cart, and the log of its writes">
    <div class="m-beacon">
      <div class="apps">
        <Tile app="catalog">
          <p>Owns the cart</p>
          <button
            type="button"
            :disabled="!carts"
            @click="run(() => carts!.catalog.add({ name: 'Compass', price: 24 }))"
          >
            cart.add(compass)
          </button>
          <button
            type="button"
            :disabled="!carts"
            @click="run(() => carts!.catalog.add({ name: 'Lantern', price: 17 }))"
          >
            cart.add(lantern)
          </button>
        </Tile>
        <Tile app="header">
          <p>Reads it</p>
          <span class="badge">Cart {{ items.length }}</span>
        </Tile>
        <Tile app="orders">
          <p>Reads it, and calls its actions</p>
          <button type="button" :disabled="!carts" @click="run(() => carts!.orders.clear())">cart.clear()</button>
          <button type="button" :disabled="!carts" @click="writeDirectly">cart.set([])</button>
        </Tile>
      </div>
      <div class="wires" aria-hidden="true"><i /><i /><i /></div>
      <div class="beacon" aria-live="polite">
        <p>
          <b>cart</b> {{ items.length ? items.map(({ name }) => name).join(', ') : 'is empty' }}
          <span v-if="items.length">€{{ total }}</span>
        </p>
        <p v-if="refused" class="refused">Refused: orders does not own the cart, so it cannot write it directly.</p>
        <ol v-else-if="entries.length">
          <li v-for="(entry, i) of entries" :key="log.length - i">
            <code>{{ entry.app }}</code>
            {{ entry.type === 'write' && entry.action ? `called ${entry.action}()` : 'defined it' }}
          </li>
        </ol>
      </div>
    </div>
    <template #caption
      >This is Lighthouse itself, running on this page. Press the buttons and watch the beacon.</template
    >
  </Diagram>
</template>

<style>
.m-beacon .apps,
.m-beacon .wires {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}

.m-beacon .m-tile {
  align-items: flex-start;
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 13px;
}

.m-beacon .m-tile .name {
  align-self: stretch;
}

.m-beacon .m-tile button {
  border: 1.5px solid currentColor;
  border-radius: 6px;
  padding: 3px 9px;
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.m-beacon .m-tile button:hover,
.m-beacon .m-tile button:focus-visible {
  background: var(--fg);
  color: var(--bg);
}

.m-beacon .badge {
  border-radius: 99px;
  padding: 2px 12px;
  background: var(--fg);
  font-weight: 600;
  color: var(--bg);
}

.m-beacon .wires i {
  justify-self: center;
  width: 1.5px;
  height: 18px;
  background: var(--m-mariner-line);
}

.m-beacon .beacon {
  min-height: 132px;
  border: 1.5px solid var(--m-mariner-line);
  border-radius: 10px;
  padding: 12px 16px;
  background: var(--m-mariner-bg);
}

.vp-doc .m-beacon .beacon > p:first-child {
  font-size: 14px;
}

.m-beacon .beacon b {
  margin-right: 6px;
  color: var(--m-mariner);
}

.m-canvas .m-beacon .beacon ol {
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
  color: var(--vp-c-text-2);
}

.m-canvas .m-beacon .beacon li {
  margin: 0;
}

.m-canvas .m-beacon .beacon li:first-child {
  color: var(--vp-c-text-1);
}

.vp-doc .m-canvas .m-beacon .refused {
  margin-top: 8px;
  color: var(--vp-c-danger-1);
}

@container (max-width: 520px) {
  .m-beacon .apps {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }

  .m-beacon .wires {
    grid-template-columns: minmax(0, 1fr);
  }

  .m-beacon .wires i:not(:first-child) {
    display: none;
  }
}
</style>
