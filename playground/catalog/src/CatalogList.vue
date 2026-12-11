<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { HelmLink } from 'mariner-fe/helm/vue'
import AddToCart from './AddToCart.vue'
import ProductIcon from './ProductIcon.vue'
import { euros, products } from './products'

const list = products()
</script>

<template>
  <section class="catalog" data-testid="catalog-list">
    <div class="catalog-intro">
      <h1>Catalog</h1>
      <p>Instruments and fittings for every voyage, packed in the harbour and shipped within two days.</p>
    </div>
    <ul class="catalog-grid">
      <li v-for="product in list" :key="product.id" class="catalog-card" :data-product="product.id">
        <ProductIcon :id="product.id" class="catalog-icon" />
        <h2 class="catalog-card-name">
          <RouterLink :to="{ name: 'item', params: { id: product.id } }">{{ product.name }}</RouterLink>
        </h2>
        <p class="catalog-card-text">{{ product.text }}</p>
        <div class="catalog-card-foot">
          <span class="catalog-price">{{ euros(product.price) }}</span>
          <AddToCart :product="product" />
        </div>
      </li>
    </ul>
    <!-- Another app's route, by name: a plain link Helm handles -->
    <p class="catalog-more"><HelmLink to="orders:list">Your orders</HelmLink></p>
  </section>
</template>
