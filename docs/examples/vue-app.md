# Vue App Example

A complete Vue 3 microfrontend with pinia store integration and cargo data.

## Config

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'app1',
  plugins: [vue()],
  shared: ['vue'],
})
```

::: info
`shared: ['vue']` loads Vue from `/_shared/vue@3/index.js` instead of bundling it into the navigator. Every app that shares `vue` uses that one copy, so multiple Vue apps share the same Vue instance. See [Shared Dependencies](../guide/shared-dependencies).
:::

## Navigator

```ts
// navigator.ts
import { type NavigatorProps, useCargo } from 'mariner-fe/navigator'
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import './src/style.css'
import App from './src/App.vue'
import { pinia } from 'navigator:shared'

export const cargo = useCargo()

// Its props are App.vue's (defineProps): type generation reads them. One Vue app per mount, each with the
// shared pinia installed
export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })

/** app1's props: a title in place of "APP 1" (App.vue's) */
export type App1Props = NavigatorProps<typeof navigator>
```

## Cargo

```ts
// cargo.ts
export const cargo = async () => {
  return {
    greeting: 'Hello from server',
    timestamp: Date.now(),
    features: { darkMode: true, beta: false },
  }
}
```

## Component with props and cargo

```vue
<!-- src/App.vue -->
<script setup lang="ts">
import { useCargo } from 'mariner-fe/navigator'

const cargo = useCargo<{ greeting: string; features: { darkMode: boolean } }>()

// The navigator's props (App1Props): a title in place of "APP 1"
defineProps<{ title?: string }>()
</script>

<template>
  <div>
    <div>{{ title ?? 'APP 1' }}</div>
    <div>{{ cargo?.greeting }}</div>
    <div>darkMode: {{ cargo?.features?.darkMode }}</div>
  </div>
</template>
```

## Mounting in HTML

```html
<div id="app1"></div>
<script type="module">
  const { navigator } = await import('http://localhost:3000/app1/navigator.js')
  const app1 = navigator.mount('#app1', { title: 'Hello' })

  // New props, state kept: app1.update({ title: 'Hello again' })
  // Remove it: app1.unmount()
</script>
```

Or as [islands](../guide/islands), two instances each with its own state:

```html
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="app1" props='{"title":"First"}'>Loading app1…</mariner-island>
<mariner-island name="app1" props='{"title":"Second"}'>Loading app1…</mariner-island>
```
