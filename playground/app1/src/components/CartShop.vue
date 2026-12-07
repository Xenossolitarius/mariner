<script setup lang="ts">
import { computed } from 'vue'
import { useLighthouse } from 'mariner-fe/lighthouse/vue'
import { addToCart, PRODUCTS } from '../cart'

// The page's cart as a ref (app3, a React app, reads the same slice)
const cart = useLighthouse('cart')
const count = computed(() => cart.value?.length ?? 0)
</script>

<template>
  <section class="shop" data-testid="app1-shop">
    <h2>Ship's store</h2>
    <ul>
      <li v-for="product in PRODUCTS" :key="product.id">
        <span class="product">{{ product.name }} · €{{ product.price }}</span>
        <button type="button" :data-product="product.id" @click="addToCart(product)">Add to cart</button>
      </li>
    </ul>
    <p data-testid="app1-cart-count">{{ count }} in the cart</p>
  </section>
</template>

<style scoped>
.shop ul {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 1em;
  padding: 0;
  list-style: none;
}
.shop li {
  display: flex;
  flex-direction: column;
  gap: 0.5em;
}
</style>
