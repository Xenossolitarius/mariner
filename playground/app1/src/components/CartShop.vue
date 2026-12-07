<script setup lang="ts">
import { emit } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/vue'
import { cart, type CartItem, PRODUCTS } from '../cart'

// How many items the page's cart holds, a read-only ref (app3, a React app, reads the same beacon)
const count = useLighthouse('cart', (items) => items.length)

/** Adds the product through the cart's action and tells the page */
const add = (product: CartItem) => {
  cart.add(product)
  emit('cart:add', product)
}
</script>

<template>
  <section class="shop" data-testid="app1-shop">
    <h2>Ship's store</h2>
    <ul>
      <li v-for="product in PRODUCTS" :key="product.id">
        <span class="product">{{ product.name }} · €{{ product.price }}</span>
        <button type="button" :data-product="product.id" @click="add(product)">Add to cart</button>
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
