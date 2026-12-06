# Cargo Data Example

End-to-end example of server-side data injection using cargo.

## Step 1: Create cargo.ts

Place `cargo.ts` next to your `navigator.ts`. The `cargo` function runs on the server and can do anything Node.js can do.

```ts
// cargo.ts
export const cargo = async () => {
  // Fetch from an API
  const users = await fetch('https://api.example.com/users').then((r) => r.json())

  // Read environment variables
  const apiKey = process.env.API_KEY

  // Return any serializable data
  return {
    users,
    buildTime: new Date().toISOString(),
    features: { darkMode: true, beta: false },
  }
}
```

## Step 2: Use useCargo() in your app

Call `useCargo()` anywhere — in your navigator entry, in components, in nested modules.

```ts
// navigator.ts
import { useCargo } from 'mariner-fe/navigator'
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

export const cargo = useCargo()

export const navigator = createVueNavigator(App)
```

```vue
<!-- src/App.vue -->
<script setup lang="ts">
import { useCargo } from 'mariner-fe/navigator'

const data = useCargo<{
  users: { name: string }[]
  buildTime: string
  features: { darkMode: boolean }
}>()
</script>

<template>
  <div v-if="data?.features.darkMode" class="dark-mode">
    <p>Built at: {{ data.buildTime }}</p>
    <ul>
      <li v-for="user in data.users" :key="user.name">{{ user.name }}</li>
    </ul>
  </div>
</template>
```

## Step 3a: Development

```bash
sail dev --all
```

In dev mode, cargo runs fresh on every page reload. Change the cargo function and refresh — new data immediately.

## Step 3b: Static build

```bash
sail build --all
```

Cargo runs once at build time (cargo mode `build`, the default). The data is frozen into the navigator's code. Good for config that doesn't change between deploys, and for any static host.

## Step 3c: Production serve (live data)

```bash
# runtime cargo: the navigator imports its data from cargo-data.js, run per request
sail build --all --cargo runtime

# Start the production server
sail serve --port 4200
```

The navigator imports its data from `/{appname}/cargo-data.js`, and the serve server answers that request by running your `cargo.ts` (`Cache-Control: no-store`). The navigator itself stays the same file for every request, and your users get up-to-date data without client-side loading spinners. On a page with the build's `importmap.js`, `<mariner-island>` fetches `cargo-data.js` together with `navigator.js`.

## Step 3d: Inline cargo (one request)

```ts
// mariner.config.ts: this app's mode, whatever sail build --cargo says
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({ mariner: 'app1', cargo: { mode: 'inline' } })
```

```bash
sail build --all
sail serve --port 4200
curl -s http://localhost:4200/app1/navigator.js | head -1
# const __MARINER_CARGO__={"users":[…],"buildTime":"2026-12-06T10:15:00.000Z","features":{…}};
```

The data arrives in `navigator.js` itself, filled in per request: no second module, but `navigator.js` is never cached (`no-store`).

::: tip
`runtime` and `inline` fit data that changes between page loads: feature flags, A/B test variants, real-time pricing. The cargo function does not see the request, so data about the visitor (who is signed in, their locale) comes from the host page as [props](../guide/islands#props). On a static host only `build` cargo works: see [Static Hosting](../guide/cargo#static-hosting).
:::

## How the data flows

| Mode                              | cargo.ts runs      | Data location                               |
| --------------------------------- | ------------------ | ------------------------------------------- |
| `sail dev`                        | Per page reload    | Virtual module (Vite transform)             |
| `sail build` (cargo mode `build`) | Once at build time | In the code of navigator.js                 |
| `--cargo runtime` + `sail serve`  | Per HTTP request   | Imported from `/{appname}/cargo-data.js`    |
| `--cargo inline` + `sail serve`   | Per HTTP request   | The first line of `/{appname}/navigator.js` |

In every mode, `useCargo()` returns the same shape of data. Your app code doesn't need to change. See [Cargo Modes](../guide/cargo#cargo-modes) for choosing one.
