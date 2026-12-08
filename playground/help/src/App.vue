<script setup lang="ts">
import { HelmLink, useHelm } from 'mariner-fe/helm/vue'
import ContactForm from './ContactForm.vue'
import HelpIndex from './HelpIndex.vue'
import HelpTopic from './HelpTopic.vue'
import { routes } from './routes'

// What the page's URL matches of help's routes: null at another app's URL, where help renders nothing
const match = useHelm(routes)
// Another app's route, by name: the order orders shows, while the page is at it (undefined elsewhere, the cart and
// the checkout too: their static paths rank above the order's). There help renders one line about it, its only
// content at another app's URL
const order = useHelm('orders:order', (order) => order?.params.id)
</script>

<template>
  <HelpIndex v-if="match?.name === 'index'" />
  <ContactForm v-else-if="match?.name === 'contact'" />
  <HelpTopic v-else-if="match?.name === 'topic'" :article="match.data" />
  <aside v-else-if="order" class="help help-aside" data-testid="order-help">
    Waiting for order {{ order }}?
    <HelmLink :routes="routes" to="topic" :params="{ topic: 'shipping' }">Delivery times</HelmLink>
  </aside>
</template>
