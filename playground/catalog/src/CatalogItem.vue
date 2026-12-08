<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { helm } from 'mariner-fe/helm'
import { HelmLink } from 'mariner-fe/helm/vue'
import AddToCart from './AddToCart.vue'
import ProductIcon from './ProductIcon.vue'
import { euros, productById } from './products'

const route = useRoute()
const product = computed(() => productById(route.params.id))
// Another app's route, by name: its handle, typed by .mariner/mariner.d.ts (MarinerRoutes); help's topic needs its
// `topic`. From the map's tables when help is not on the page
const shipping = helm('help:topic').href({ topic: 'shipping' })
</script>

<template>
  <section class="catalog" data-testid="catalog-item">
    <p class="catalog-back"><RouterLink :to="{ name: 'list' }">Back to the catalog</RouterLink></p>
    <div v-if="product" class="catalog-detail">
      <ProductIcon :id="product.id" class="catalog-icon catalog-icon-large" />
      <div class="catalog-detail-body">
        <h1>{{ product.name }}</h1>
        <p class="catalog-detail-text">{{ product.text }}</p>
        <div class="catalog-card-foot">
          <p class="catalog-price catalog-price-large" data-testid="price">{{ euros(product.price) }}</p>
          <AddToCart :product="product" />
        </div>
        <p class="catalog-links">
          <a :href="shipping">How we ship</a>
          <span aria-hidden="true"> · </span>
          <span>Past orders: <HelmLink to="orders:order" :params="{ id: '1' }">Order 1</HelmLink></span>
          <span aria-hidden="true"> · </span>
          <HelmLink to="orders:cart">View your cart</HelmLink>
        </p>
      </div>
    </div>
    <h1 v-else>No such item</h1>
  </section>
</template>
