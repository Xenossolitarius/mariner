<script setup lang="ts">
import Box from './Box.vue'
import Diagram from './Diagram.vue'

/** A fleet's two modes: each app a Vite of its own, or one Vite for all */
</script>

<template>
  <Diagram
    label="The two modes of a fleet. Isolated: header, catalog and orders each have a Vite of their own and their own dependencies. Shared: one Vite holds the three apps, which share their dependencies and code."
  >
    <div class="m-fleets">
      <div class="m-group">
        <p class="title">Isolated (the default)</p>
        <div class="m-row">
          <Box kind="header" title="header"><Box kind="mariner" note="Vite" /></Box>
          <Box kind="catalog" title="catalog"><Box kind="mariner" note="Vite" /></Box>
          <Box kind="orders" title="orders"><Box kind="mariner" note="Vite" /></Box>
        </div>
        <p class="note">Each app has its own dependencies, in the versions it wants</p>
      </div>
      <div class="m-group">
        <p class="title">Shared</p>
        <div class="m-group mariner">
          <div class="m-row">
            <Box kind="header" title="header" />
            <Box kind="catalog" title="catalog" />
            <Box kind="orders" title="orders" />
          </div>
          <p class="title">One Vite</p>
        </div>
        <p class="note">One set of dependencies, and code the apps share is loaded once</p>
      </div>
    </div>
    <template v-if="$slots.default" #caption><slot /></template>
  </Diagram>
</template>

<style>
.m-fleets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 270px), 1fr));
  gap: 16px;
}

.m-fleets .note {
  text-align: center;
  color: var(--vp-c-text-2);
}

.m-fleets .m-box .m-box {
  margin-top: 4px;
  padding: 2px 6px;
}

.m-fleets > .m-group {
  justify-content: space-between;
}
</style>
