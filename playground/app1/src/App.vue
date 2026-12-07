<script setup lang="ts">
import HelloWorld from './components/HelloWorld.vue'
import CartShop from './components/CartShop.vue'
import { useCargo } from 'mariner-fe/navigator'

const cargo = useCargo<{ greeting: string; features: { darkMode: boolean } }>()

// The navigator's props (App1Props): a title in place of "APP 1"
defineProps<{ title?: string }>()
</script>

<template>
  <div>
    <div>{{ title ?? 'APP 1' }}</div>
    <div>APP 11111</div>
    <div data-testid="cargo-greeting">{{ cargo?.greeting }}</div>
    <div data-testid="cargo-features">darkMode: {{ cargo?.features?.darkMode }}</div>
    <a href="https://vitejs.dev" target="_blank">
      <img src="/vite.svg" class="logo" alt="Vite logo" />
    </a>
    <a href="https://vuejs.org/" target="_blank">
      <img src="./assets/vue.svg" class="logo vue" alt="Vue logo" />
    </a>
  </div>
  <HelloWorld msg="Vite + Vue" />
  <CartShop />
</template>

<style scoped>
.logo {
  height: 6em;
  padding: 1.5em;
  will-change: filter;
  transition: filter 300ms;
}
.logo:hover {
  filter: drop-shadow(0 0 2em #646cffaa);
}
.logo.vue:hover {
  filter: drop-shadow(0 0 2em #42b883aa);
}
</style>
