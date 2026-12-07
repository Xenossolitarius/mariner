<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { HelmLink } from 'mariner-fe/helm/vue'
import { ITEMS } from './items'
</script>

<template>
  <section class="catalog" data-testid="catalog-list">
    <h1>Catalog</h1>
    <ul>
      <li v-for="item in ITEMS" :key="item.id">
        <RouterLink :to="{ name: 'item', params: { id: item.id } }">{{ item.name }}</RouterLink>
        <span> · €{{ item.price }}</span>
      </li>
    </ul>
    <!-- Another app's route, by name: a plain link Helm handles -->
    <p><HelmLink to="orders:list">Your orders</HelmLink></p>
  </section>
</template>

<style scoped>
.catalog ul {
  padding: 0;
  list-style: none;
}
</style>
