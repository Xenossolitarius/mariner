<script setup lang="ts">
import { computed, ref } from 'vue'
import PageSketch from './PageSketch.vue'
import Tile from './Tile.vue'

/** The home page's picture: three apps in three frameworks on one page, sharing a cart you can fill */
const PRODUCTS = [
  { name: 'Compass', price: 24 },
  { name: 'Lantern', price: 17 },
  { name: 'Sextant', price: 96 },
  { name: 'Sea chart', price: 12 },
]

const cart = ref<Record<string, number>>({ Compass: 1 })
const lines = computed(() => PRODUCTS.filter((product) => cart.value[product.name]))
const count = computed(() => Object.values(cart.value).reduce((sum, n) => sum + n, 0))
const total = computed(() => lines.value.reduce((sum, { name, price }) => sum + price * cart.value[name], 0))

const add = (name: string) => (cart.value = { ...cart.value, [name]: (cart.value[name] ?? 0) + 1 })
</script>

<template>
  <div class="m-shop" role="group" aria-label="A shop page made of three apps that share one cart">
    <PageSketch url="shop.example.com">
      <Tile app="header">
        <span class="cart">Cart {{ count }}</span>
      </Tile>
      <div class="apps">
        <Tile app="catalog">
          <ul>
            <li v-for="product of PRODUCTS" :key="product.name">
              <span>{{ product.name }}</span>
              <button type="button" :aria-label="`Add ${product.name} to the cart`" @click="add(product.name)">
                Add
              </button>
            </li>
          </ul>
        </Tile>
        <Tile app="orders">
          <ul class="order">
            <li v-for="{ name, price } of lines" :key="name">
              <span>{{ cart[name] }} {{ name }}</span><span>€{{ price * cart[name] }}</span>
            </li>
          </ul>
          <span class="total"><span>Total</span><b>€{{ total }}</b></span>
          <button type="button" class="clear" :disabled="!count" @click="cart = {}">Clear</button>
        </Tile>
      </div>
    </PageSketch>
  </div>
</template>

<style>
.m-shop {
  width: 100%;
  border-radius: 12px;
  box-shadow: var(--m-shadow);
}

.m-shop .m-page {
  border-radius: 12px;
}

.m-shop .m-page > .bar {
  min-height: 30px;
  padding: 6px 12px;
}

.m-shop .m-page > .bar i {
  width: 8px;
  height: 8px;
}

.m-shop .m-page > .body {
  gap: 10px;
  padding: 12px;
}

.m-shop .apps {
  gap: 10px;
}

.m-shop .m-tile {
  gap: 8px;
  border-radius: 8px;
  padding: 9px 11px;
  font-size: 14px;
}

.m-shop .m-tile.header {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
}

.m-shop .m-tile .name {
  align-items: baseline;
}

.m-shop .m-tile .framework {
  font-size: 12px;
}

.m-shop .cart {
  border: 1.5px solid currentColor;
  border-radius: 99px;
  padding: 1px 10px;
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.m-shop ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.m-shop li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 32px;
  font-size: 13px;
  color: var(--vp-c-text-1);
}

.m-shop .order {
  flex: 1;
  min-height: 128px;
}

.m-shop .total {
  display: flex;
  justify-content: space-between;
  border-top: 1.5px solid var(--line);
  padding-top: 6px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.m-shop button {
  border: 1.5px solid currentColor;
  border-radius: 99px;
  padding: 2px 11px;
  font-size: 12px;
  font-weight: 600;
  color: var(--fg);
}

.m-shop button:hover:not(:disabled),
.m-shop button:focus-visible {
  background: var(--fg);
  color: var(--bg);
}

.m-shop button:disabled {
  opacity: 0.5;
}

.m-shop .clear {
  align-self: flex-start;
}

@media (max-width: 420px) {
  .m-shop .apps {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
}
</style>
