<script setup lang="ts">
import { useLighthouse } from 'mariner-fe/lighthouse/vue'
import { addToCart } from './cart'
import type { AddToCartProps } from './types'

const props = defineProps<AddToCartProps>()

// How many of it the cart holds, a read-only ref: computed again when the cart changes, by any app's action (the
// orders app's +/−, a clear at checkout) or another tab's (the beacon syncs)
const inCart = useLighthouse('harbor:cart', (lines) => lines?.find((line) => line.id === props.product.id)?.qty ?? 0)
</script>

<template>
  <span class="catalog-add">
    <span v-if="inCart" class="catalog-in-cart" data-testid="in-cart">{{ inCart }} in cart</span>
    <button
      type="button"
      class="catalog-button"
      :aria-label="`Add to cart: ${product.name}`"
      :data-add="product.id"
      @click="addToCart(product)"
    >
      Add to cart
    </button>
  </span>
</template>
