<script setup lang="ts">
import type { AppName } from './apps'

/** A thing in a diagram: Mariner's (indigo), yours (grey, the default), an app (its color), or a file */
withDefaults(
  defineProps<{ kind?: 'yours' | 'mariner' | 'file' | 'ghost' | AppName; title?: string; note?: string }>(),
  { kind: 'yours' },
)
</script>

<template>
  <div class="m-box" :class="kind">
    <strong v-if="title || $slots.title"><slot name="title">{{ title }}</slot></strong>
    <span v-if="note || $slots.note" class="note"><slot name="note">{{ note }}</slot></span>
    <slot />
  </div>
</template>

<style>
.m-box {
  --fg: var(--m-yours);
  --line: var(--m-yours-line);
  --bg: var(--m-yours-bg);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  border: 1.5px solid var(--line);
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--bg);
  text-align: center;
  overflow-wrap: break-word;
}

.m-box > strong {
  font-weight: 600;
  color: var(--fg);
}

.m-box > .note {
  font-size: 12px;
  color: var(--vp-c-text-2);
}

.m-box.mariner {
  --fg: var(--m-mariner);
  --line: var(--m-mariner-line);
  --bg: var(--m-mariner-bg);
}

.m-box.header {
  --fg: var(--m-header);
  --line: var(--m-header-line);
  --bg: var(--m-header-bg);
}

.m-box.catalog {
  --fg: var(--m-catalog);
  --line: var(--m-catalog-line);
  --bg: var(--m-catalog-bg);
}

.m-box.orders {
  --fg: var(--m-orders);
  --line: var(--m-orders-line);
  --bg: var(--m-orders-bg);
}

.m-box.help {
  --fg: var(--m-help);
  --line: var(--m-help-line);
  --bg: var(--m-help-bg);
}

.m-box.file > strong {
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  font-weight: 500;
}

.m-box.file {
  border-radius: 3px 12px 3px 3px;
}

.m-box.ghost {
  border-style: dashed;
  background: none;
}
</style>
