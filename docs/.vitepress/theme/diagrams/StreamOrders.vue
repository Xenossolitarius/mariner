<script setup lang="ts">
import Diagram from './Diagram.vue'
import Film from './Film.vue'
import Frame from './Frame.vue'

/** The two orders of a streamed page, with a slow catalog */
</script>

<template>
  <Diagram
    label="A streamed page whose catalog is slow, in its two orders. In order: the header’s HTML arrives, the page waits for the catalog, then the catalog, the orders and the rest arrive. In any order: the whole page arrives with Loading in each tag, the header and the orders are filled in, then the catalog."
  >
    <Film title="In order: each app where it stands, the page waits for it">
      <Frame text="The page arrives as far as the header" header="html" catalog="none" orders="none" />
      <Frame text="It waits there for the slow catalog" header="live" catalog="none" orders="none" />
      <Frame text="The catalog, then everything after it" header="live" catalog="html" orders="html" />
    </Film>
    <Film title="In any order: the whole page first, each app when it is ready">
      <Frame
        text="The whole page comes, with “Loading…” in each tag"
        header="fallback"
        catalog="fallback"
        orders="fallback"
      />
      <Frame text="The quick apps are filled in" header="live" catalog="fallback" orders="live" />
      <Frame text="The slow one follows" header="live" catalog="html" orders="live" />
    </Film>
    <template #caption>The catalog is the slow app here.</template>
  </Diagram>
</template>
