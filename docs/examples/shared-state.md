# Shared State Example

Cross-app state sharing using a pinia store exposed via `navigator:shared`.

## The shared navigator

The `shared` app exports a pinia instance and a counter store for other apps to consume.

```ts
// shared/navigator.ts
import { createPinia } from 'pinia'
import { defineStore } from 'pinia'

export const pinia = createPinia()

export const useCounter = defineStore('counter', {
  state: () => ({ counter: 0 }),
  actions: {
    update() {
      this.counter++
    },
  },
})
```

```ts
// shared/mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'shared',
  shared: ['vue', 'pinia'],
})
```

The store only works across apps if they all use the same Vue and Pinia. A Vue app that uses the store only through `navigator:shared` needs `shared: ['vue']`; one that also imports `pinia` itself (`storeToRefs`, its own stores) should share `pinia` too.

::: info
The shared app exports no `navigator`: nothing mounts it. It only exports data and stores for other apps to import.
:::

## Consuming from another app

```ts
// app1/navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'
import { pinia } from 'navigator:shared'

// One Vue app per mount, each with the shared pinia installed
export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
```

```vue
<!-- app1/src/components/HelloWorld.vue -->
<script setup lang="ts">
import { useCounter } from 'navigator:shared'

const counterStore = useCounter()
</script>

<template>
  <button @click="counterStore.update">Shared count is {{ counterStore.counter }}</button>
</template>
```

## How it works

1. `navigator:shared` resolves to `/shared/navigator.js` at runtime
2. Both apps import the same module URL — the browser caches it as a singleton
3. The pinia instance is shared, so store state is synchronized across all apps on the page, and across every instance of each (every Vue app the navigators create installs the same pinia)

## Multiple apps on one page

When two Vue apps both use `navigator:shared`, they share the same pinia instance. Clicking a counter in one app updates the counter in the other:

```html
<div id="app1"></div>
<div id="tailwind-vue"></div>
<script type="module">
  const [{ navigator: nav1 }, { navigator: navTw }] = await Promise.all([
    import('/app1/navigator.js'),
    import('/tailwind-vue/navigator.js'),
  ])
  nav1.mount('#app1')
  navTw.mount('#tailwind-vue')
</script>
```

Both apps see the same `useCounter()` state because the browser deduplicates the `/shared/navigator.js` import. The same holds for [islands](../guide/islands):

```html
<script type="module" src="/mariner-island.js"></script>

<mariner-island name="app1"></mariner-island>
<mariner-island name="tailwind-vue"></mariner-island>
```
