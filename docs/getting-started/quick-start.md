# Quick Start

This guide creates a Vue microfrontend from scratch and puts it on a page in the two simplest [ways to use Mariner](./ways-to-use): from a script, and with an island tag.

## 1. Create the App

`sail create` writes a new app from a template (Vue, React, Preact, Svelte, Solid, Lit or plain JavaScript, in TypeScript or JavaScript):

```bash
mkdir my-workspace && cd my-workspace
npx --package mariner-fe sail create my-app --framework vue
```

In a terminal, leave the flags out and it asks: the name, the folder, the framework, TypeScript or JavaScript, a fleet, dependencies to share and a sample cargo. In a workspace that has `mariner-fe` installed, `sail create` (or `pnpm sail create`) does the same, and puts the app next to the others.

It ends with what to run next:

```bash
cd my-app && npm install
npx sail dev
```

See [`sail create`](../api/cli#sail-create) for every option.

## 2. What It Wrote

`sail create` writes the files an app needs; to set one up by hand, install `mariner-fe vite vue @vitejs/plugin-vue` and write the same.

Every Mariner microfrontend has a `mariner.config.ts` at its root. It tells Mariner how to build and serve the app:

```ts
// mariner.config.ts
import vue from '@vitejs/plugin-vue'
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [vue()],
})
```

The `mariner` field is your app's unique name. It determines the URL path where your navigator module will be served. `defineMarinerConfig()` types the config; `sail build` applies Mariner's build options either way. A navigator that exports nothing fails its build.

## 3. The Navigator

The navigator is the entry point of your microfrontend. It exports the `navigator` a host page mounts, and anything else other apps can import:

```ts
// navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

// The props are App.vue's (its defineProps): { title?: string }, in other apps' types too (sail generate)
export const navigator = createVueNavigator(App)
```

With a minimal component to go with it:

```vue
<!-- src/App.vue -->
<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ title?: string }>()

const count = ref(0)
</script>

<template>
  <section class="my-app">
    <h1>{{ title ?? 'my-app' }}</h1>
    <button type="button" @click="count++">count is {{ count }}</button>
  </section>
</template>
```

`navigator.mount(target, props)` renders one instance of the app and returns its `{ update, unmount }`. See [Navigators](../guide/navigators).

## 4. Start the Dev Server

Run the Mariner dev server:

```bash
npx sail dev
```

With more than one app, `sail dev` asks which apps to run in a terminal (or pass `--all`). Running `npx sail` with no command opens a guided setup that asks what to do (create an app, dev, build, serve…), then prints the command line for next time. When something does not work, `npx sail doctor` checks the workspace and says how to fix what it finds.

Your navigator module is now available at:

```
http://localhost:3000/my-app/navigator.js
```

::: tip
The URL pattern is always `/{appname}/navigator.js`, derived from the `mariner` field in your config.
:::

## 5. Mount in a Host Page

To consume the microfrontend, import the navigator module from any HTML page and mount it with a CSS selector:

```html
<!DOCTYPE html>
<html>
  <body>
    <div id="app"></div>

    <script type="module">
      import { navigator } from 'http://localhost:3000/my-app/navigator.js'

      const app = navigator.mount('#app', { title: 'Hello' })
      // Later: app.update({ title: 'Hi' }) keeps its state; app.unmount() removes it
    </script>
  </body>
</html>
```

Or with no script of your own, with an [island](../guide/islands): load the island runtime once, then put a tag where the app goes:

```html
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="my-app" props='{"title":"Hello"}'>Loading…</mariner-island>
```

In production, it is the same one script, pointed at the build. `sail build --all` writes `dist/my-app/navigator.js`, the app's code with every import linked, and `dist/mariner-island.js`; deploy `dist/` and import it from where it is served:

```html
<div id="app"></div>
<script type="module">
  import { navigator } from 'https://mfe.example.com/my-app/navigator.js'

  navigator.mount('#app')
</script>
```

The page needs no import map: the navigator loads its chunks, its [shared dependencies](../guide/shared-dependencies) and the other apps it imports by itself. See [Building for Production](../guide/building#one-script-tag).

## 6. Import from Other Apps

Once you have multiple microfrontends, they can import from each other using the `navigator:` virtual module syntax:

```ts
import { pinia } from 'navigator:shared'
```

This allows explicit, type-safe cross-app communication without global variables or custom events.

## Next Steps

- Pick how the app gets onto your real page, rendered on the server or not: [Ways to Use Mariner](./ways-to-use).
- Learn about [Project Structure](./project-structure) to understand how Mariner organizes your code.
- Check a workspace with [`sail doctor`](../api/cli#sail-doctor): Node, configs, fleets, shared dependencies, dev ports, types.
- Before deploying some apps, check their imports of the others with [`sail check`](../guide/check).
