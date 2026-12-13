<script setup lang="ts">
/**
 * A picture in the docs: a figure with its caption. `label` says in words what the picture shows, for a reader who
 * cannot see it; `live` is for one with buttons, whose parts are read one by one instead
 */
defineProps<{ label: string; live?: boolean; plain?: boolean }>()
</script>

<template>
  <figure class="m-diagram" :class="{ plain }">
    <div class="m-canvas" :role="live ? 'group' : 'img'" :aria-label="label"><slot /></div>
    <figcaption v-if="$slots.caption"><slot name="caption" /></figcaption>
  </figure>
</template>

<style>
.m-diagram {
  margin: 24px 0;
}

.m-canvas {
  container-type: inline-size;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  padding: 24px;
  background: var(--m-surface);
  line-height: 1.4;
  font-size: 13px;
  color: var(--vp-c-text-1);
}

.m-diagram.plain > .m-canvas {
  border: 0;
  padding: 0;
  background: none;
}

.m-canvas p,
.vp-doc .m-canvas p {
  margin: 0;
  line-height: inherit;
}

.vp-doc .m-canvas code {
  padding: 0;
  background: none;
  font-size: 12px;
  color: inherit;
}

.m-diagram > figcaption {
  margin: 10px 4px 0;
  line-height: 22px;
  font-size: 14px;
  color: var(--vp-c-text-2);
}

.m-diagram > figcaption p {
  margin: 0;
  line-height: inherit;
}

@media (max-width: 640px) {
  .m-canvas {
    padding: 14px;
  }
}
</style>
