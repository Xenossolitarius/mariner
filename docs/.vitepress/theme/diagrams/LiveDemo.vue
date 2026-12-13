<script setup lang="ts">
import { withBase } from 'vitepress'
import { computed, ref } from 'vue'
import screenshot from '../../../../packages/mariner/e2e/screenshots/harbor-page.jpeg'

/**
 * Harbor, the live demo, inside a guide: its picture until the reader starts it, then the page itself. It is built
 * after the docs (`pnpm showcase:build`), so `pnpm docs:dev` has none and shows the published one
 */
const props = withDefaults(defineProps<{ path?: string; title?: string }>(), { path: '', title: 'Try it in the demo' })

const PUBLISHED = 'https://xenossolitarius.github.io/mariner/showcase/'

const running = ref(false)
const src = computed(() => `${import.meta.env.DEV ? PUBLISHED : withBase('/showcase/')}${props.path}`)
</script>

<template>
  <section class="m-demo" :aria-label="title">
    <div class="what">
      <p class="title">{{ title }}</p>
      <slot />
      <p class="actions">
        <button v-if="!running" type="button" @click="running = true">Start it here</button>
        <button v-else type="button" @click="running = false">Close it</button>
        <a :href="src" target="_self">Open the full page</a>
      </p>
    </div>
    <iframe v-if="running" :src="src" title="Harbor, the live demo" />
    <button v-else type="button" class="picture" aria-label="Start the demo here" @click="running = true">
      <img :src="screenshot" alt="" loading="lazy" />
    </button>
  </section>
</template>

<style>
.m-demo {
  overflow: hidden;
  margin: 24px 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--m-surface);
}

.m-demo > .what {
  padding: 18px 22px;
}

.vp-doc .m-demo .title {
  margin: 0;
  font-weight: 600;
}

.vp-doc .m-demo .what > :not(.title) {
  margin: 8px 0 0;
}

.m-demo .actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 18px;
}

.m-demo .actions button {
  border-radius: 99px;
  padding: 5px 16px;
  background: var(--vp-button-brand-bg);
  font-size: 14px;
  font-weight: 600;
  color: var(--vp-button-brand-text);
}

.m-demo .actions button:hover {
  background: var(--vp-button-brand-hover-bg);
}

.m-demo .actions a {
  font-size: 14px;
}

.m-demo > .picture {
  display: block;
  overflow: hidden;
  width: 100%;
  height: 260px;
  border-top: 1px solid var(--vp-c-divider);
}

.m-demo > .picture img {
  width: 100%;
  transition: transform 0.4s;
}

.m-demo > .picture:hover img {
  transform: scale(1.02);
}

.m-demo > iframe {
  display: block;
  width: 100%;
  height: min(680px, 80vh);
  border: 0;
  border-top: 1px solid var(--vp-c-divider);
  background: #fff;
}

@media (prefers-reduced-motion: reduce) {
  .m-demo > .picture img {
    transition: none;
  }
}
</style>
