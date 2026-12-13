<script setup lang="ts">
import Diagram from './Diagram.vue'
import Film from './Film.vue'
import Frame from './Frame.vue'

/** What a visitor sees while a page with islands loads: in the browser only, rendered on a server, or both */
withDefaults(defineProps<{ show?: 'browser' | 'server' | 'both' }>(), { show: 'both' })
</script>

<template>
  <Diagram
    :label="
      show === 'browser'
        ? 'Three moments of a page view. The page arrives with Loading in each tag; then each app’s code loads, and the first one runs; then every app runs.'
        : show === 'server'
          ? 'Three moments of a page view. The page arrives with every app’s HTML in it; the code loads while the visitor reads; then every app runs.'
          : 'Two page views in three moments each. In the browser only: the page arrives with Loading in each tag, the first app runs, then all of them. Rendered on a server: the page arrives with every app’s HTML, the code loads while the visitor reads, then all of them run.'
    "
  >
    <Film v-if="show !== 'server'" :title="show === 'both' ? 'In the browser only' : undefined">
      <Frame
        text="Your page arrives, with what you put inside each tag"
        header="fallback"
        catalog="fallback"
        orders="fallback"
      />
      <Frame text="Each app’s code loads on its own" header="live" catalog="fallback" orders="fallback" />
      <Frame text="Each app starts in its tag" />
    </Film>
    <Film v-if="show !== 'browser'" :title="show === 'both' ? 'Rendered on a server' : undefined">
      <Frame text="Your page arrives with the apps’ HTML in it" header="html" catalog="html" orders="html" />
      <Frame text="The code loads while the visitor reads" header="live" catalog="html" orders="html" />
      <Frame text="Each app takes over the HTML it finds" />
    </Film>
    <template v-if="$slots.default" #caption><slot /></template>
  </Diagram>
</template>
