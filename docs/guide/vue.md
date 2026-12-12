# Vue Guide

Mariner provides first-class support for Vue microfrontends through the `createVueNavigator` adapter.

## Creating a Vue Navigator

Import `createVueNavigator` from `mariner-fe/navigator/vue` and give it your root component:

```ts
// navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

// The props are App.vue's: { title?: string }
export const navigator = createVueNavigator(App)
```

Each `mount` creates its own Vue app (`createApp`) rendering the component, so a page can mount the app several times, each instance with its own state. `mount` returns the instance's `{ update, unmount }`:

```ts
const app = navigator.mount('#app1', { title: 'Hello' })
app.update({ title: 'Hello again' })
app.unmount()
```

`mariner-fe/navigator/vue` imports `vue`, which your app has installed: `vue` is an optional peer dependency of `mariner-fe`, needed only by Vue apps.

## Props

The component receives the navigator's props as Vue props:

```vue
<!-- src/App.vue -->
<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ title?: string }>()

const count = ref(0)
</script>

<template>
  <h1>{{ title ?? 'my-app' }}</h1>
  <button type="button" @click="count++">count is {{ count }}</button>
</template>
```

The props are a `shallowReactive` object: `update` replaces its keys, and the component re-renders with its state kept (`count` stays where it was). Props the component does not declare fall through as attributes, as with any Vue component.

TypeScript infers the props from the component when it sees its type: a component made with `defineComponent`, or a `.vue` file in an app that type-checks with Golar (TypeScript 7) or vue-tsc (TypeScript 5/6), as `sail create` sets up. [Type generation](./type-generation#vue-components) reads them too, so other apps and [islands](./islands#typed-islands) get the navigator's props from `defineProps` or the component's `props` option, with no generic. Where TypeScript sees the component only through a `declare module '*.vue'` shim, the navigator takes any props in the app's own code; give them explicitly there, `createVueNavigator<{ title?: string }>(App)`. See [Typing Props](./navigators#typing-props).

The props' type may be another file's:

```vue
<script setup lang="ts">
import type { CardProps } from './types'

const props = defineProps<CardProps>()
</script>
```

This works with every TypeScript, 7 included. `defineProps<CardProps>()` makes Vue's compiler read `types.ts`, which it does through TypeScript's JavaScript API, and TypeScript 7 no longer has one: with Vue alone the component fails to compile (`[@vue/compiler-sfc] Failed to load TypeScript, which is required for resolving imported types`). On TypeScript 7, `sail dev` and `sail build` give the app's Vue compiler what it needs to find and read those files (relative imports, your `tsconfig.json`'s `paths`, a package's types), so there is nothing to configure; a `script.fs` you pass to `vue()` is still used to read them.

## Plugins and App Config: `setup`

`setup` runs on each Vue app before it mounts, once per mount. Install plugins and set app-level config there:

```ts
// navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import { createPinia } from 'pinia'
import App from './src/App.vue'

const pinia = createPinia()

export const navigator = createVueNavigator(App, {
  setup: (app) => {
    app.use(pinia)
    app.config.errorHandler = (error) => console.error(error)
  },
})
export { pinia }
```

A plugin instance created at the top of the module (like `pinia` above) is shared by every instance of the app; create it inside `setup` to give each instance its own.

With server rendering (`ssr: true`, experimental), a router and a pinia made at the top of the module stay as they are: on the server they are the page view's own (one per page view, shared by its islands), the router at the page's URL when it is on Helm's history, and `hydrate` gives the browser's pinia the stores the server rendered and waits for the router before it adopts the server's HTML ([vue-router and Pinia on the server](./ssr-state-and-routes#vue-router-and-pinia-on-the-server)).

After `setup`, each instance adds its target's `id` to `app.config.idPrefix` (`v-{id}`, or after the prefix `setup` set), so two islands of the app give other `useId`s ([Ids](../api/navigator#ids)).

An `app.config.errorHandler` set in `setup` keeps running: the adapter calls it, and also reports each error as a `mariner:error` event on the target. When the first render throws, the adapter unmounts the app and puts back what the target held. See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

## Cross-App Imports

You can import exports from other microfrontends using the `navigator:` prefix. For example, to reuse a shared Pinia instance from a `shared` app, install it in each app the navigator creates:

```ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import { pinia } from 'navigator:shared'
import App from './src/App.vue'

export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
```

Every app that installs that pinia, in this microfrontend or another, shares its stores.

This virtual module syntax is resolved by Mariner at build time and dev time. The imported values are whatever the other app exports from its `navigator.ts`.

::: tip
Cross-app imports work in both dev and build modes. In dev mode, each app runs on its own Vite dev server, and Mariner resolves the virtual modules across servers.
:::

## Using `useCargo()`

The `useCargo()` composable works inside Vue components with `<script setup>`:

```vue
<script setup lang="ts">
import { useCargo } from 'mariner-fe/navigator'

const cargo = useCargo<{ userId: string }>()
</script>

<template>
  <div>User: {{ cargo.userId }}</div>
</template>
```

`useCargo()` gives the data the app's `cargo.ts` returned on the server (see [Cargo](./cargo)). It is read once for the module, so every instance of the app sees the same data. What the host page passes when it mounts the app are the props.

## CSS Handling

In build mode, styles are automatically injected into the DOM by `vite-plugin-css-injected-by-js`. You do not need to manually link any CSS files -- built navigator bundles include their styles inline. The `<style>` element they add carries the page's nonce under a [Content Security Policy](./csp).

::: info
In dev mode, Vite handles CSS via its standard HMR mechanism. No extra configuration is needed.
:::

## Tailwind CSS 4

To use Tailwind CSS 4 in a Vue microfrontend, add the `@tailwindcss/vite` plugin to your Mariner config:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [vue(), tailwindcss()],
})
```

Then import Tailwind in your app's CSS entry point as usual:

```css
@import 'tailwindcss';
```
