# Vue Guide

A Vue app becomes a Mariner app with two small files beside it: a config with its name, and a **navigator**, which says how a page starts the app. Your components stay ordinary Vue components.

<Diagram label="The app has three files: src/App.vue is your component, navigator.ts says how a page starts it, and mariner.config.ts has its name. Mariner makes one module of them, and a tag puts the app on a page.">
  <Flow>
    <div class="m-column" style="min-width: 150px">
      <Box kind="catalog" title="src/App.vue" note="your component" />
      <Box kind="file" title="navigator.ts" note="how a page starts it" />
      <Box kind="file" title="mariner.config.ts" note="its name and plugins" />
    </div>
    <Arrow />
    <Box kind="mariner" title="One module" note="navigator.js" />
    <Arrow label="one tag" />
    <PageSketch><Box kind="catalog" title="my-app" note="Vue" /></PageSketch>
  </Flow>
</Diagram>

## What You Need

Vue 3.3 or newer, and Vue's Vite plugin:

::: code-group

```bash [pnpm]
pnpm add vue
pnpm add -D mariner-fe vite @vitejs/plugin-vue
```

```bash [npm]
npm install vue
npm install -D mariner-fe vite @vitejs/plugin-vue
```

:::

Or let `sail create my-app --framework vue` write the whole app, with the files below.

## The Smallest App

A component:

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

The navigator, which hands it to Mariner:

```ts
// navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

export const navigator = createVueNavigator(App)
```

And the config, with the app's name and its Vite plugins:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [vue()],
})
```

Start it with `sail dev` and open `http://localhost:3000/_preview/my-app`: the app alone, with a panel to change its props. On a page of your own, an [island](./islands) tag puts it there:

```html
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="my-app" props='{"title":"Hello"}'>Loading…</mariner-island>
```

## Props and Updates

What the page gives the app arrives as Vue props. A tag has them in its `props`, as JSON. A script passes them to `mount`:

```js
import { navigator } from 'http://localhost:3000/my-app/navigator.js'

const app = navigator.mount('#my-app', { title: 'Hello' })

app.update({ title: 'Hello again' }) // new title, same count
app.unmount() // the app is removed
```

`update` replaces the props and the app keeps its state. Changing the tag's `props` does the same.

TypeScript reads the navigator's props from `defineProps`, so you write them once. [More on their types](#props-types).

## Plugins, Pinia and vue-router

Each time the app is mounted, Mariner makes a new Vue app. `setup` runs on it before it mounts, so install plugins there:

```ts
// navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import { createPinia } from 'pinia'
import App from './src/App.vue'

const pinia = createPinia()

export const navigator = createVueNavigator(App, {
  setup: (app) => app.use(pinia),
})
```

This `pinia` is made once, at the top of the file, so every instance of the app shares its stores. Make it inside `setup` to give each instance its own.

Apps can share one Pinia too. An app named `shared` exports it, and each app that installs it sees the same stores:

```ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import { pinia } from 'navigator:shared'
import App from './src/App.vue'

export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
```

The whole example, with what the two apps need for it: [Shared State](../examples/shared-state).

vue-router works as usual, on the page's history: use `createHelmHistory()` in place of `createWebHistory()`. See [Helm](./helm#vue-router).

## Styles

Use `<style>`, `<style scoped>` or an imported CSS file, as in any Vue app. A build puts the CSS into the app's JavaScript, which adds it to the page, so there is no stylesheet to link.

### Tailwind CSS 4

Add its Vite plugin to the config:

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

Then import Tailwind in the app's CSS:

```css
@import 'tailwindcss';
```

## Data From the Server

Data the app needs on every page comes from its **cargo**: a function in `cargo.ts` that runs on the server. It can call an API or read a database, and its secrets stay there.

```ts
// cargo.ts, beside navigator.ts
export const cargo = async () => ({
  greeting: 'Hello from the server',
})
```

```vue
<script setup lang="ts">
import { useCargo } from 'mariner-fe/navigator'

// null when the function failed
const cargo = useCargo<{ greeting: string } | null>()
</script>

<template>
  <p v-if="cargo">{{ cargo.greeting }}</p>
</template>
```

The function runs on each page load in `sail dev`, and once in `sail build` unless you pick another [cargo mode](./cargo#cargo-modes). Every instance of the app gets the same data. What differs from one place to the next is a [prop](#props-and-updates). See [Cargo](./cargo).

## Shared State and Links {#lighthouse-and-helm}

Apps on one page often need the same cart, or a link to each other's pages. [Lighthouse](./lighthouse) holds the state they share, and [Helm](./helm) is the page's router.

```vue
<script setup lang="ts">
import { useLighthouse } from 'mariner-fe/lighthouse/vue'
import { HelmLink } from 'mariner-fe/helm/vue'

// A read-only ref
const count = useLighthouse('cart', (items) => items.length)
</script>

<template>
  <HelmLink to="orders:cart">{{ count }} in the cart</HelmLink>
</template>
```

`cart` is a piece of shared state (a **beacon**) and `orders:cart` is a page of the app `orders`. Each is defined by the app that owns it, and this app imports neither.

| Function                             | What it does                                                                              |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `useLighthouse(key, select?)`        | The value, or what `select` takes from it, as a read-only ref                             |
| `useLighthousePending(key)`          | Whether one of its [tasks](./lighthouse#tasks-actions-that-wait) runs, as a read-only ref |
| `useLighthouseEvent(name, listener)` | Calls `listener` for each [event](./lighthouse#events) of that name                       |
| `useHelm(route, select?)`            | The page's route, when it is this one: its params and data, as a read-only ref            |
| `useHelmNavigate()`                  | Gives you `navigate`, to go to a page from code                                           |
| `useLeaveGuard(guard)`               | Asks before the visitor leaves the app's page                                             |
| `<HelmLink to params>`               | A link to a route of any app                                                              |

The first three are in `mariner-fe/lighthouse/vue`, the others in `mariner-fe/helm/vue`. To change shared state, call one of its actions: `lighthouse('cart').clear()`, with `lighthouse` from `mariner-fe/lighthouse`.

### Imports From Other Apps

An app can also use another app's code, such as a helper it exports from its `navigator.ts`:

```ts
import { someUtil } from 'navigator:shared'
```

This works in `sail dev` and in builds. The value is whatever the other app exports. See [Imports Between Apps](./virtual-modules).

## Islands Inside the App

`MarinerIsland` shows another app among your own elements. The other app loads and runs on its own, and follows the `props` you give it:

```vue
<script setup lang="ts">
import { MarinerIsland } from 'mariner-fe/navigator/vue'
</script>

<template>
  <MarinerIsland name="cart" :props="{ currency: 'EUR' }" fallback="Loading the cart…" class="cart" />
</template>
```

It runs in the browser only: the server sends the fallback. All its props: [Islands Inside an App](./islands#islands-inside-an-app).

## Server Rendering

A server can send the app's HTML with the page, so visitors see it before its code has loaded. This is experimental: it may change in a minor release.

```ts
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-app',
  ssr: true,
  plugins: [vue()],
})
```

`navigator.ts` stays as it is. Read the cargo inside a component, and keep `window` and `document` out of what renders. [Preparing an App](./ssr-apps) has the details, and [Server Rendering](./server-rendering) shows the servers that can render it.

## Hot Updates {#hmr}

They work with no setup: an edited component is replaced in place, without a page load, and so is its CSS. An edit to `navigator.ts` or `cargo.ts` loads the page again.

## Advanced

### Instances and Mount Targets

Each `mount` creates a Vue app of its own (`createApp`), so a page can mount the app several times, each instance with its own state.

The target is a CSS selector or an element. A string is always a selector: `navigator.mount('my-app')` looks for an `<my-app>` element, not for `id="my-app"`. When nothing matches, `mount` throws `mariner: no element matches the mount target "my-app"`.

### Props Types

TypeScript takes the navigator's props from the component when it sees the component's type:

- a component made with `defineComponent`;
- a `.vue` file in an app that type-checks with Golar (TypeScript 7) or vue-tsc (TypeScript 5 and 6), as `sail create` sets up.

[Type generation](./type-generation#vue-components) reads them too, from `defineProps` or the `props` option. Other apps and [islands](./islands#typed-islands) get them with no generic.

In an app that has only a `declare module '*.vue'` shim, TypeScript knows nothing about the component, and the navigator takes any props in the app's own code. Give them yourself there: `createVueNavigator<{ title?: string }>(App)`. See [Typing Props](./navigators#typing-props).

#### Types From Another File

The props' type may be imported:

```vue
<script setup lang="ts">
import type { CardProps } from './types'

const props = defineProps<CardProps>()
</script>
```

This works with every TypeScript, 7 included, and there is nothing to configure. Vue's compiler has to read `types.ts` for it, through TypeScript's JavaScript API, which TypeScript 7 no longer has. With Vue alone such a component fails to compile (`[@vue/compiler-sfc] Failed to load TypeScript, which is required for resolving imported types`). `sail dev` and `sail build` give the compiler what it needs to find and read those files: relative imports, the `paths` of your `tsconfig.json`, a package's types. A `script.fs` you pass to `vue()` is still used to read them.

#### How the Props Behave

The props are a `shallowReactive` object. `update` replaces its keys: one you leave out is gone. Props the component does not declare fall through as attributes, as with any Vue component.

### More on `setup`

Set app-level config in `setup` too, an error handler for example:

```ts
export const navigator = createVueNavigator(App, {
  setup: (app) => {
    app.use(pinia)
    app.config.errorHandler = (error) => console.error(error)
  },
})
export { pinia }
```

After `setup`, each instance adds its target's `id` to `app.config.idPrefix` (`v-{id}`, or after the prefix `setup` set). So `useId` gives different ids in two islands of the app ([Ids](../api/navigator#ids)).

The adapter's other option is `name`: another name in errors, measures and the [Lighthouse](./lighthouse) and [Helm](./helm) functions than [the app's own](./navigators#the-app-s-name), which the build gives.

### Errors

An error in the app is a `mariner:error` event on the target. When the first render throws, the adapter unmounts the app and puts back what the target held. An `app.config.errorHandler` from `setup` keeps running: the adapter calls it, and reports the error as well. See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

### Sharing Vue

Each app bundles its own Vue, so two apps can use two versions. `shared: ['vue']` in the apps' configs loads one copy for every app that shares it. See [Shared Dependencies](./shared-dependencies).

`vue` is an optional peer dependency of `mariner-fe`: only an app that imports `mariner-fe/navigator/vue` needs it.

### Rendering and Hydrating

With `ssr: true`, a router and a Pinia made at the top of a module stay as they are. On the server each is the page view's own: one per page view, shared by the app's islands on it, the router at the page's URL when it is on Helm's history. In the browser, Pinia gets the stores the server rendered with, and the app waits for its router before it takes over the server's HTML. See [vue-router and Pinia on the server](./ssr-state-and-routes#vue-router-and-pinia-on-the-server).

### Content Security Policy

The `<style>` a build adds carries the page's nonce. Under Trusted Types, Vue needs its own policy named in the page's header: `trusted-types mariner vue`. See [Content Security Policy](./csp).
