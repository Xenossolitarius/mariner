<script setup lang="ts">
/** Moments one after the other: a row of `Frame`s, one under the other where there is no room */
defineProps<{ title?: string }>()
</script>

<template>
  <div class="m-film">
    <p v-if="title" class="title">{{ title }}</p>
    <ol>
      <slot />
    </ol>
  </div>
</template>

<style>
.m-film + .m-film {
  margin-top: 28px;
}

.m-film > .title {
  margin-bottom: 10px;
  font-size: 14px;
  font-weight: 600;
}

.m-canvas .m-film > ol {
  display: grid;
  grid-auto-columns: minmax(0, 1fr);
  grid-auto-flow: column;
  gap: 18px;
  margin: 0;
  padding: 0;
  list-style: none;
}

@container (max-width: 520px) {
  .m-canvas .m-film > ol {
    grid-auto-flow: row;
    gap: 14px;
  }
}
</style>
