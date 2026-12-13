<script setup lang="ts">
/** Things in a row with arrows between them; `column` one under the other, `keep` in a row however narrow it gets */
defineProps<{ column?: boolean; keep?: boolean }>()
</script>

<template>
  <div :class="column ? 'm-column' : ['m-flow', { keep }]"><slot /></div>
</template>

<style>
.m-flow {
  display: flex;
  align-items: stretch;
  gap: 8px;
}

.m-flow > .m-box,
.m-flow > .m-column,
.m-flow > .m-group {
  flex: 3 1 0;
  justify-content: center;
}

.m-flow > .m-page {
  flex: 5 1 0;
}

.m-column {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.m-flow > .m-column > .m-box {
  padding-inline: 6px;
}

/* Several things in one place: a server, a page, a machine */
.m-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  border: 1.5px solid var(--m-yours-line);
  border-radius: 10px;
  padding: 10px;
  background: var(--m-yours-bg);
}

.m-group > .title {
  font-weight: 600;
  text-align: center;
  color: var(--m-yours);
}

.m-group.mariner {
  border-color: var(--m-mariner-line);
  background: color-mix(in srgb, var(--m-mariner-bg) 45%, var(--m-yours-bg));
}

.m-group.mariner > .title {
  color: var(--m-mariner);
}

.m-row {
  display: grid;
  grid-auto-columns: minmax(0, 1fr);
  grid-auto-flow: column;
  gap: 8px;
}

@container (max-width: 520px) {
  .m-flow:not(.keep) {
    flex-direction: column;
  }

  .m-flow:not(.keep) > .m-box,
  .m-flow:not(.keep) > .m-column,
  .m-flow:not(.keep) > .m-group,
  .m-flow:not(.keep) > .m-page {
    flex: 0 0 auto;
  }
}
</style>
