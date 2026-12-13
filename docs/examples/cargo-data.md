# Cargo Data Example

An app that shows a list of users, with the list fetched on the server. The same code works in every setup. Only when the data is fetched changes: once at the build, or on each page load.

<CargoModes />

The function that fetches it is the app's **cargo**. The [Cargo guide](../guide/cargo) has all of it.

## 1. Write the Cargo

Put `cargo.ts` next to your `navigator.ts`. It runs on the server and can do what Node.js can:

```ts
// cargo.ts
export const cargo = async () => {
  // Read the server's environment: the key stays there
  const apiKey = process.env.API_KEY

  // Fetch from an API
  const users = await fetch('https://api.example.com/users', {
    headers: { Authorization: `Bearer ${apiKey}` },
  }).then((r) => r.json())

  // Return any data JSON can hold
  return {
    users,
    buildTime: new Date().toISOString(),
    features: { darkMode: true, beta: false },
  }
}
```

What it returns is public: every visitor can read it. So return the users, never the key.

## 2. Use It in the App

Call `useCargo()` in a component, or in any other file of the app:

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

The navigator is the usual one:

```ts
// navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

export const navigator = createVueNavigator(App)
```

## 3. Develop

```bash
sail dev --all
```

The cargo runs on every page load. Edit `cargo.ts` and the page loads again with the new data.

## 4. Build for a Static Host

```bash
sail build --all
```

The cargo runs once, during the build, and the data becomes part of the app's code. This is the default mode, `build`. It is right for data that changes only when you deploy, and it works on any static host.

## 5. Or Serve Fresh Data

When the data changes between page loads (feature flags, prices, the variants of an A/B test), build with the `runtime` mode and let Mariner's server run the cargo:

```bash
# runtime cargo: the app imports its data
# from cargo-data.js, run per request
sail build --all --cargo runtime

# Start the production server
sail serve --port 4200
```

The app's code is the same file for everyone. Its data comes from `/{appname}/cargo-data.js`, for which `sail serve` runs your `cargo.ts` on each request.

A static host cannot do this: there, [only `build` cargo works](../guide/cargo#static-hosting).

::: tip Data about the visitor
The cargo function does not see the request, so it does not know who is signed in or their language. That comes from your page, as [props](../guide/islands#props).
:::

## Advanced

### Data Inside the App's Code: `inline`

With the `inline` mode the data arrives in `navigator.js` itself, filled in per request. There is no second file to load, but `navigator.js` is never cached (`no-store`). This config sets it for one app, whatever `sail build --cargo` says:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({ mariner: 'app1', cargo: { mode: 'inline' } })
```

```bash
sail build --all
sail serve --port 4200
curl -s http://localhost:4200/app1/navigator.js | head -1
# const __MARINER_CARGO__={"users":[…],"buildTime":"2026-12-06T10:15:00.000Z","features":{…}};
```

### Where the Data Is in Each Mode

| Mode                              | `cargo.ts` runs    | The data is                                 |
| --------------------------------- | ------------------ | ------------------------------------------- |
| `sail dev`                        | Per page load      | In a virtual module (a Vite transform)      |
| `sail build` (cargo mode `build`) | Once at build time | In the code of `navigator.js`               |
| `--cargo runtime` + `sail serve`  | Per HTTP request   | Imported from `/{appname}/cargo-data.js`    |
| `--cargo inline` + `sail serve`   | Per HTTP request   | The first line of `/{appname}/navigator.js` |

`useCargo()` returns the same shape of data in all of them, so the app's code does not change. The fourth mode, `page`, takes the data from your backend's page and needs no `cargo.ts`. [Cargo Modes](../guide/cargo#cargo-modes) helps you choose.

### How `runtime` Data Is Loaded

`cargo-data.js` is sent with `Cache-Control: no-store`, while `navigator.js` stays the same file for every request. On a page with the build's `importmap.js`, `<mariner-island>` fetches the two together, so the data costs no extra wait and the app needs no loading state.
