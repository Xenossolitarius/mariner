<script setup lang="ts">
import { HelmLink } from 'mariner-fe/helm/vue'
import { TOPICS } from './articles'
import { routes } from './routes'
</script>

<template>
  <section class="help" data-testid="help-index">
    <h1>Help</h1>
    <ul>
      <li v-for="topic in TOPICS" :key="topic.id">
        <HelmLink :routes="routes" to="topic" :params="{ topic: topic.id }">{{ topic.title }}</HelmLink>
      </li>
    </ul>
    <p>
      <HelmLink :routes="routes" to="contact">Write to us</HelmLink>
      <span> · </span>
      <!-- Other apps' routes, by name -->
      <HelmLink to="orders:order" :params="{ id: '2' }">Where is order 2?</HelmLink>
      <span> · </span>
      <HelmLink to="catalog:list">Browse the catalog</HelmLink>
    </p>
  </section>
</template>

<style scoped>
.help ul {
  padding: 0;
  list-style: none;
}
</style>
