# ⚓ Mariner

Mariner is a free and open-source framework offering an intuitive and extendable approach to the modern microfrontend architecture.

It provides a number of ways it can be used while maintaining performance, scale, extendibility by being highly agnostic and only enforcing best practices

- [Standalone app islands](https://xenossolitarius.github.io/mariner/guide/islands), one tag in any HTML page
- [Backend template language integration](https://xenossolitarius.github.io/mariner/guide/islands#from-a-server-template)
- [Server rendering](https://xenossolitarius.github.io/mariner/guide/server-rendering) (experimental): in your Node server (Next.js, Nuxt, Express), from your backend (Laravel, Rails, Django, Spring Boot and others), or with Mariner in front of your site
- [Microfrontend federations](https://xenossolitarius.github.io/mariner/guide/virtual-modules)
- [Shared state and events across apps and frameworks (Lighthouse)](https://xenossolitarius.github.io/mariner/guide/lighthouse)
- [Navigation across apps and frameworks (Helm)](https://xenossolitarius.github.io/mariner/guide/helm)

Not sure which one is yours? [Ways to Use Mariner](https://xenossolitarius.github.io/mariner/getting-started/ways-to-use) compares them.

📖 **Documentation: [xenossolitarius.github.io/mariner](https://xenossolitarius.github.io/mariner/)** · [Live demo](https://xenossolitarius.github.io/mariner/showcase/) · [Quick Start](https://xenossolitarius.github.io/mariner/getting-started/quick-start) · [Guide](https://xenossolitarius.github.io/mariner/getting-started/) · [API Reference](https://xenossolitarius.github.io/mariner/api/) · [CLI](https://xenossolitarius.github.io/mariner/api/cli/) · [Examples](https://xenossolitarius.github.io/mariner/examples/showcase)

### Table of Contents

- ⛵ [How it works](#how-it-works)
- 🚀 [Getting Started](#getting-started)
- 💻 [Framework Development](#framework-development)
- 🧩 [Combine microfrontends](#combine-microfrontends)
- 💡 [Lighthouse (Shared State)](#lighthouse)
- 🚢 [Fleets](#fleets)
- 🌓 [Modes](#modes)
- 🏠 [Local development](#local-development)
- 🚧 [HMR](#hmr)
- 📦 [Cargo (Server-Side Data)](#cargo)
- 🔧 [Build](#build)
- 🚀 [Serve](#serve)
- 🧰 [Type Generation](#type-generation)
- ❤️ [Contribute](#contribute)
- ⚖️ [License](#license)

---

## <a name="how-it-works">⛵ How it works</a>

Mariner is a framework built on top of Vite but unlike module federation it doesn't mandate the developer to opt into a framework per say. Everything which works with Vite has a pretty good chance to work with Mariner microfrontend. Mariner is framework agnostic.
Microfrontend is whatever you decide microfrontend is.

What it does is force modern technological conventions:

### Monorepo

Mariner scans the folder structure and will pick up all the microfrontends inside regardless of the level. Monorepos are not mandatory but they make dependency management easier.

### ES modules

Through aliasing it is enabling the microfrontend coupling and communication assuring the deterministic execution of microfrontends. Everything working on your machine should work on the cloud too.

### Typescript

Although not mandatory it offers type generation that you can easily include into your framework for type safe microfrontends.

### Static builds

By default Mariner makes microfrontends work like SPA meaning it's full client side rendering, and any static host can serve them. An app's HTML can also come [from the build](https://xenossolitarius.github.io/mariner/guide/prerendering), still on a static host, or [from a server](https://xenossolitarius.github.io/mariner/guide/server-rendering) (both experimental).

## <a name="getting-started">🚀 Getting Started</a>

To start with Mariner just install the package with any of the package managers locally or globally.

```bash
npm install mariner-fe
```

Open up any vite project or scaffold a new one, Mariner is framework agnostic. As long as it can be built as ES module its supported.

Create two files in the root project directory:

- mariner.config.js|ts
- navigator.js|ts

For the config just import the vite.config inside your mariner.config
only mandatory field is `mariner` where you need to give a name to the microfrontend for the registration. If you want to use Vue for example just add vue plugin and you are good to go

```ts
/* mariner.config.ts */
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'app1',
  plugins: [vue()],
})
```

The navigator will build as an ES module. It exports a `navigator` whose `mount(target, props)` renders the app into an element (a CSS selector or the element itself) and returns a handle to update or unmount that instance. Next to it, it can export anything else: a few components, stores, utilities

```ts
/* navigator.ts */
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import './src/style.css'
import App from './src/App.vue'

export const navigator = createVueNavigator(App)
```

After that you can import it into your DOM any way you see fit (keep in mind of ES module)

```html
<div id="app1"></div>
<script type="module">
  import { navigator } from 'http://localhost:3000/app1/navigator.js'

  const app1 = navigator.mount('#app1', { title: 'Hello' })
  // app1.update({ title: 'Hi' }) keeps its state, app1.unmount() removes it
</script>
```

or with an app island, no script of your own: load the island runtime once and put a tag where the app goes

```html
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="app1" props='{"title":"Hello"}'>Loading…</mariner-island>
```

A backend template can write the props as a `<script type="application/json">` child instead of the attribute (each engine's escaping for both forms: [Islands](https://xenossolitarius.github.io/mariner/guide/islands#from-a-server-template))

Step by step, with `sail create` writing these files for you: see the [Quick Start](https://xenossolitarius.github.io/mariner/getting-started/quick-start).

## <a name="framework-development">💻 Framework Development</a>

Mariner is framework agnostic although it does bundle Vue, React, Preact, Svelte, Solid and Lit helpers if you need a XSS safe way to expose your micro apps to the runtime environment. Always be aware when exposing an ES module especially if the DOM is not fully in your control (3rd party integration).

Each adapter has its own entry, so an app installs only its own framework (they are optional peer dependencies). Every `mount` creates a new instance of the app with its own state: one page can mount an app several times.

**Vue**

```ts
/* navigator.ts */
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import './src/style.css'
import App from './src/App.vue'
import { pinia } from 'navigator:shared'

// One Vue app per mount; plugins go in setup
export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
```

**React**

```ts
/* navigator.ts */
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { NavigatorApp } from './src/main-navigator'

// One React root per mount; the props are NavigatorApp's
export const navigator = createReactNavigator(NavigatorApp)
```

**Anything else**: write the navigator by hand with `defineNavigator` from `mariner-fe/navigator`; its `mount(target, props)` returns `{ update, unmount }`.

Coming from contract v1 (`createVueNavigator(createApp(App))`, `createReactNavigator(createRoot, App)`, `navigator.unmount()`)? See [Migrating from 1.x/2.x](https://xenossolitarius.github.io/mariner/guide/navigators#migrating-from-1-x-2-x-contract-v1) in the docs.

More in the [Navigators](https://xenossolitarius.github.io/mariner/guide/navigators), [Vue](https://xenossolitarius.github.io/mariner/guide/vue) and [React](https://xenossolitarius.github.io/mariner/guide/react) guides and the [Navigator API](https://xenossolitarius.github.io/mariner/api/navigator).

## <a name="combine-microfrontends">🧩 Combine microfrontends</a>

Mariner exposes a mechanism of combining microfrontends through module aliasing in build time.
The mechanism is quite simple:
If the name of the microfrontend is for example `app1` then it is going to be prefixed with `navigator:` resulting in an `navigator:app1` import that gets transformed into `/app1/navigator.js` in dev and build. You can add rootBase if you need to shift the hosting to for example `/microfe`.
You can do pretty much everything you can do in your code editor. Beware of extensive granularity because it will make a difference in your network speed and unintentional bundle size.

```vue
<template>
  <button type="button" @click="counterStore.update">Shared store count is {{ counterStore.counter }}</button>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useCounter } from 'navigator:shared'

const counterStore = useCounter()
</script>

<style scoped>
button {
  color: #888;
}
</style>
```

See [Virtual Modules](https://xenossolitarius.github.io/mariner/guide/virtual-modules) and [Shared Dependencies](https://xenossolitarius.github.io/mariner/guide/shared-dependencies).

## <a name="lighthouse">💡 Lighthouse (Shared State)</a>

Lighthouse (`mariner-fe/lighthouse`) is the page's store and event hub: every app on the page, whatever its framework, and the host page share the same state and the same events, without importing each other. A piece of state is a beacon: the app that owns it defines it with its actions (and its tasks, the actions that wait for a request), any app reads it by key and changes it through them, and only its owners write it directly. Beacons are shallow signals (replace values, never mutate them), and apps type them with `declare global { interface MarinerState { cart: typeof cart } }`, which type generation shares with the other apps. Mariner loads one small core per page (about 5 kB gzipped) and `sail check` catches definitions that disagree and actions no definition has.

```ts
// app1 (Vue): defines the cart and owns it
import { defineBeacon } from 'mariner-fe/lighthouse'

export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: 'app1',
  persist: 'session',
  actions: {
    add: (items, item: CartItem) => [...items, item],
    clear: (): CartItem[] => [],
  },
})
```

```tsx
// app3 (React): reads it, empties it through its action
import { lighthouse } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/react'

const count = useLighthouse('cart', (items) => items?.length ?? 0)
const clear = () => lighthouse('cart').clear()
```

```html
<!-- The host page, through importmap.js -->
<script type="module">
  import { on } from 'mariner-fe/lighthouse'
  on('cart:add', (item, { app }) => console.log(`${app} added ${item.name}`))
</script>
```

Vue (`mariner-fe/lighthouse/vue`), React (`mariner-fe/lighthouse/react`), Preact, Svelte, Solid, Lit and plain JavaScript; persistence, sync across tabs, the initial values carried by the import maps, and a section in the dev overlay. See the [Lighthouse guide](https://xenossolitarius.github.io/mariner/guide/lighthouse) and its [API](https://xenossolitarius.github.io/mariner/api/lighthouse).

## <a name="fleets">🚢 Fleets</a>

Because the microfrontend workflow can extend to 1k+ developers it can encompass an infinite number of microfrontends. Because this architecture is hard to scale, more dev than build mariner offers an extensive CLI journey for selecting which microfrontends to run.

You can also name the microfrontends that run together in `fleet.config.ts`, with what the whole workspace has in common:

```ts
import { defineFleetConfig } from 'mariner-fe'

export default defineFleetConfig({
  fleets: {
    'team-A': ['app1', 'app2'],
    'team-B': ['auth', 'app3'],
  },
  defaults: { shared: ['vue'] },
  dev: { fleet: 'team-A', port: 3100 },
})
```

Mariner reads it from the directory it runs in (a `fleet.config.json` too): plain `sail dev` then runs team A, and `sail dev --fleet team-B` the other. See [Fleets](https://xenossolitarius.github.io/mariner/guide/fleets).

## <a name="modes">🌓 Modes</a>

Mariner can build with modes. It leverages the vite modes enabling the `.env` files to pull specific configurations.

This can be a very powerful feature combined with aliases where you can expose entire configuration in a single microfrontend to the rest of your federation.

Add fleets to the mix and it makes for a really nice CI/CD workflow where you can reduce the amount of builds by just rebuilding the configuration microfrontend and moving it to the rest of the built fleet. See [Modes](https://xenossolitarius.github.io/mariner/guide/environment#modes).

## <a name="local-development">🏠 Local development</a>

There are couple of workflows that are available when using Mariner locally. You can host everything locally in dev mode or you can combine
from other sources like your test/stage environment or prebuilt microfrontends (static hosting). In case you need combination of sources
the [`importmap`](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/script/type/importmap) is a great native DOM solution to this problem.

For example:

```html
<script type="importmap">
  {
    "imports": {
      "/app1/navigator.js": "http://localhost:3000/app1/navigator.js"
      "/app2/navigator.js": "/app2/navigator.js"
    }
  }
</script>
<script type="module" src="/app1/navigator.js"></script>
<script type="module" src="/app2/navigator.js"></script>
```

This way you can locally host only affected microfrontends and not put such a heavy load to your local machine.

Also you can use this mechanism to override certain microfrontends and redirect to a _different build_ for a specific market you are supporting.

See [Import Maps](https://xenossolitarius.github.io/mariner/guide/import-maps) and [the dev import map](https://xenossolitarius.github.io/mariner/guide/dev-server#the-dev-import-map).

## <a name="hmr">🔥 HMR </a>

Hot Module Replacement works out of the box for all Vite-supported frameworks (Vue, React, etc.). Each microfrontend gets its own HMR WebSocket connection in isolated mode, or shares one in shared fleet mode.

**Cross-app HMR**: When a navigator file changes in one app, all other apps automatically reload to pick up the updated exports. This means editing `shared/navigator.ts` will trigger a reload in every app that imports from `navigator:shared`.

**Cargo HMR**: Changes to `cargo.ts` files trigger an automatic full reload, re-executing the cargo function and injecting fresh data — no manual refresh needed.

See [HMR](https://xenossolitarius.github.io/mariner/guide/dev-server#hmr-hot-module-replacement) in the dev server guide.

## <a name="cargo">📦 Cargo (Server-Side Data)</a>

Sometimes your microfrontend needs data that only exists on the server — API responses, feature flags, database values, environment config. Cargo is a simple way to get that data into your app without client-side fetching.

### How it works

1. Create a `cargo.ts` file next to your navigator
2. Export a `cargo` function that returns whatever data you need
3. Call `useCargo()` anywhere in your app — the data is already there

### Step 1: Define your data

Create `cargo.ts` in your microfrontend root (next to `navigator.ts`). This file runs on the server — you have full access to Node.js, databases, APIs, environment variables, anything.

```ts
/* cargo.ts */
export const cargo = async () => {
  const users = await fetch('https://api.example.com/users').then((r) => r.json())
  return {
    users,
    buildTime: new Date().toISOString(),
    features: { darkMode: true },
  }
}
```

### Step 2: Use the data

Call `useCargo()` from anywhere in your app. It works in the navigator entry, Vue components, React components, or any nested module — there's no restriction on where you call it.

```ts
/* navigator.ts */
import { useCargo } from 'mariner-fe/navigator'

export const cargo = useCargo()
```

```vue
<!-- src/App.vue — works in components too -->
<script setup lang="ts">
import { useCargo } from 'mariner-fe/navigator'

const data = useCargo<{ users: User[]; features: { darkMode: boolean } }>()
</script>

<template>
  <div v-if="data?.features.darkMode">Dark mode enabled</div>
</template>
```

Every call to `useCargo()` in the same app returns the same data — it's a singleton per microfrontend.

### When does the data load?

In `sail dev` the cargo runs on every page reload. A build delivers it by the app's **cargo mode**: `cargo: { mode }` in its `mariner.config`, else `sail build --cargo <mode>`, else `build`:

| Cargo mode        | What happens                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `build` (default) | Cargo runs once at build time — the data is in the bundle, any static host serves it            |
| `runtime`         | `sail serve` runs it for each request of `/{app}/cargo-data.js`, a module the navigator imports |
| `inline`          | `sail serve` runs it for each request of `navigator.js` and puts the data in its first line     |

For most teams, `build` is all you need. `runtime` and `inline` are for live data in production without rebuilding: `runtime` keeps `navigator.js` cacheable and fetches the data beside it, `inline` sends code and data in one uncached request. See [Cargo Modes](https://xenossolitarius.github.io/mariner/guide/cargo#cargo-modes).

## <a name="build">🔧 Build </a>

Build and type generation are done by node workers meaning they run in parallel. Mariner generally tries to decouple
dependencies, runtime, build time as much as possible in dev and build. Although the dev server is inefficient to spawn as different processes the build and type generation benefit from parallelization. There is no golden number of threads so the CLI adds the `--threads` flag which enables you to fine tune performance for your fleet and CI/CD. See [Building for Production](https://xenossolitarius.github.io/mariner/guide/building).

## <a name="serve">🚀 Serve</a>

If you need your microfrontends to serve fresh data on every request in production (not frozen at build time), Mariner ships a lightweight Node.js server.

```bash
sail build --cargo runtime   # Cargo per request for the apps whose config sets no cargo.mode
sail serve                   # Start the production server
```

With `runtime` cargo, each navigator imports its data from `/{app}/cargo-data.js` instead of carrying it. For that request the serve server:

1. Runs your `cargo.ts` to get fresh data (API calls, database queries, feature flags)
2. Answers with that data as a module (`Cache-Control: no-store`)

The navigator code itself never changes between requests, so it stays cacheable, and `<mariner-island>` fetches both at once. With `inline` cargo the serve server puts the data in `navigator.js` itself, per request.

This means your users get server-fresh data without any client-side loading spinners or waterfall requests. Each microfrontend gets its own data — there's no cross-contamination between apps.

This also enables **independent deployment**: update one microfrontend's bundle without rebuilding the others. The serve server picks up changes automatically. See [Serve Mode](https://xenossolitarius.github.io/mariner/guide/serve-mode), and [Nitro](https://xenossolitarius.github.io/mariner/guide/nitro) for other runtimes and the edge.

Every build is kept as a **release**, so you can go back or try one out without building again:

```bash
sail build -n app1 --release pr-123 --no-promote   # record a PR build, not live
sail promote app1 pr-123 --canary 10               # give it to 10% of users (sail serve)
sail rollback app1                                 # back to the release live before
```

Where you turn overrides on (`sail serve --overrides`, or `sail build --overrides` for static hosts; off by default, signed with `SAIL_OVERRIDE_SECRET`), testers can force a release for themselves with `?mariner=app1@pr-123` on any page that loads `importmap.js`. See the [Releases guide](https://xenossolitarius.github.io/mariner/guide/releases).

Before deploying some apps, `sail check --against https://mfe.example.com` checks that every name an app imports from another app is still exported, both ways. See [Checking Imports Across Apps](https://xenossolitarius.github.io/mariner/guide/check).

## <a name="type-generation">🧰 Type generation </a>

Mariner takes **typescript** as a first class citizen and exposes a command `generate` which will ,as long as the navigator is in typescript, generate
a folder from the microfrontend selection named `.mariner` which will contain all the exposed types.

From there you can opt-in into using those types by importing them to your local `tsconfig` file. See [Type Generation](https://xenossolitarius.github.io/mariner/guide/type-generation).

## <a name="contribute">❤️ Contribute</a>

We invite you to contribute and help improve Mariner 💚

## <a name="license">⚖️ License</a>

[MIT](./LICENSE)
