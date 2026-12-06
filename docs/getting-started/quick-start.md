# Quick Start

This guide walks you through creating a Vue microfrontend with Mariner from scratch.

## 1. Create the App

`sail create` writes a new app from a template (Vue, React or plain JavaScript, in TypeScript or JavaScript):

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

The `mariner` field is your app's unique name. It determines the URL path where your navigator module will be served. Keep `defineMarinerConfig()`: it keeps the navigator's exports in a build, where a plain object would build an empty module (`sail doctor` checks it).

## 3. The Navigator

The navigator is the entry point of your microfrontend. It exports the components and functions that other apps (or the host page) can consume:

```ts
// navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator'
import { createApp } from 'vue'
import App from './src/App.vue'

export const navigator = createVueNavigator(createApp(App))
```

With a minimal component to go with it:

```vue
<!-- src/App.vue -->
<script setup lang="ts">
import { ref } from 'vue'

const count = ref(0)
</script>

<template>
  <section>
    <h1>my-app</h1>
    <button type="button" @click="count++">count is {{ count }}</button>
  </section>
</template>
```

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

To consume the microfrontend, import the navigator module from any HTML page:

```html
<!DOCTYPE html>
<html>
  <body>
    <div id="app"></div>

    <script type="module">
      import { navigator } from 'http://localhost:3000/my-app/navigator.js'

      navigator.mount('#app')
    </script>
  </body>
</html>
```

In production, it is the same one script, pointed at the build. `sail build --all` writes `dist/my-app/navigator.js`, the app's code with every import linked; deploy `dist/` and import it from where it is served:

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

- Learn about [Project Structure](./project-structure) to understand how Mariner organizes your code.
- Check a workspace with [`sail doctor`](../api/cli#sail-doctor): Node, configs, fleets, shared dependencies, dev ports, types.
