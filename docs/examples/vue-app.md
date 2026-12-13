# Vue App Example

`app1` is a Vue app that gets something from everywhere: a title from the page, a greeting from the server, and a counter it shares with another app. These are all its files.

<Diagram label="app1 gets its title from the page as a prop, its greeting from its cargo.ts on the server, and its counter from a store in the app named shared.">
  <Flow>
    <div class="m-column">
      <Box title="The page" note="a title, as a prop" />
      <Box kind="mariner" title="cargo.ts" note="a greeting, from the server" />
      <Box title="The shared app" note="a counter, in a Pinia store" />
    </div>
    <Arrow />
    <Box kind="catalog" title="app1" note="shows all three" />
  </Flow>
</Diagram>

The [Vue guide](../guide/vue) explains each part. The app is in the repository, a little longer than here: [`playground/app1`](https://github.com/Xenossolitarius/mariner/tree/main/playground/app1).

## Config

The app's name, its Vite plugin, and the packages it shares:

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

`shared: ['vue']` loads Vue from `/_shared/vue@3/index.js` instead of putting it into the app's code. Every app that shares `vue` uses that one copy. This app needs it for the Pinia store below: a store works across apps only when they run one Vue. See [Shared Dependencies](../guide/shared-dependencies).

## Data From the Server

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

## Navigator

```ts
// navigator.ts
import { type NavigatorProps, useCargo } from 'mariner-fe/navigator'
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import './src/style.css'
import App from './src/App.vue'
import { pinia } from 'navigator:shared'

// Other apps may import it: import { cargo } from 'navigator:app1'
export const cargo = useCargo()

// Each mount is a Vue app of its own, with the shared pinia installed
export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })

/** app1's props, App.vue's: a title in place of "APP 1" */
export type App1Props = NavigatorProps<typeof navigator>
```

The `shared` app, which exports `pinia`, is in the [Shared State example](./shared-state#a-pinia-store-navigator-shared).

## Component

```vue
<!-- src/App.vue -->
<script setup lang="ts">
import { useCargo } from 'mariner-fe/navigator'
import { useCounter } from 'navigator:shared'

// From the page
defineProps<{ title?: string }>()

// From the server: what cargo.ts returned
const cargo = useCargo<{ greeting: string; features: { darkMode: boolean } }>()

// From the shared app
const counterStore = useCounter()
</script>

<template>
  <div>
    <div>{{ title ?? 'APP 1' }}</div>
    <div>{{ cargo?.greeting }}</div>
    <div>darkMode: {{ cargo?.features?.darkMode }}</div>
    <button @click="counterStore.update">Shared count is {{ counterStore.counter }}</button>
  </div>
</template>
```

## On a Page

As [islands](../guide/islands), here two instances of the app, each with its own title:

```html
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="app1" props='{"title":"First"}'>Loading app1…</mariner-island>
<mariner-island name="app1" props='{"title":"Second"}'>Loading app1…</mariner-island>
```

Or from a script of your own:

```html
<div id="app1"></div>
<script type="module">
  const { navigator } = await import('http://localhost:3000/app1/navigator.js')
  const app1 = navigator.mount('#app1', { title: 'Hello' })

  // New props, state kept: app1.update({ title: 'Hello again' })
  // Remove it: app1.unmount()
</script>
```

Both instances show the same greeting and the same count. The title is each one's own.
