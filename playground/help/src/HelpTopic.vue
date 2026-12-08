<script setup lang="ts">
import { HelmLink } from 'mariner-fe/helm/vue'
import type { Article } from './articles'
import { routes } from './routes'

// The loader's result: an article, null for an unknown topic, undefined when the loader failed
defineProps<{ article: Article | null | undefined }>()
</script>

<template>
  <section class="help" data-testid="help-topic">
    <div class="help-card">
      <template v-if="article">
        <h1>{{ article.title }}</h1>
        <p class="help-article" data-testid="article">{{ article.text }}</p>
      </template>
      <h1 v-else-if="article === null">No such topic</h1>
      <h1 v-else>The article did not load</h1>
      <p class="help-links">
        <HelmLink :routes="routes" to="index">All topics</HelmLink>
        <HelmLink :routes="routes" to="contact">Still stuck? Write to us</HelmLink>
      </p>
    </div>
  </section>
</template>
