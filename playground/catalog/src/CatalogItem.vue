<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { helm } from 'mariner-fe/helm'
import { HelmLink } from 'mariner-fe/helm/vue'
import { ITEMS } from './items'

const route = useRoute()
const item = computed(() => ITEMS.find((item) => item.id === route.params.id))
// Another app's route, by name: its handle, typed by .mariner/mariner.d.ts (MarinerRoutes); help's topic needs its
// `topic`. From the map's tables when help is not on the page
const shipping = helm('help:topic').href({ topic: 'shipping' })
</script>

<template>
  <section class="catalog" data-testid="catalog-item">
    <template v-if="item">
      <h1>{{ item.name }}</h1>
      <p>{{ item.text }}</p>
      <p data-testid="price">€{{ item.price }}</p>
    </template>
    <h1 v-else>No such item</h1>
    <p>
      <a :href="shipping">How we ship</a>
      <span> · </span>
      <HelmLink to="orders:order" :params="{ id: '1' }">Order 1</HelmLink>
    </p>
    <p><RouterLink :to="{ name: 'list' }">Back to the catalog</RouterLink></p>
  </section>
</template>
