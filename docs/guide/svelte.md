# Svelte Guide

Mariner supports Svelte microfrontends through the `createSvelteNavigator` adapter. It needs Svelte 5 (runes), and Svelte 5.20 or later for server rendering.

## Creating a Svelte Navigator

Import `createSvelteNavigator` from `mariner-fe/navigator/svelte` and give it your root component:

```ts
// navigator.ts
import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'
import App from './src/App.svelte'

export const navigator = createSvelteNavigator(App)
```

Each `mount` mounts the component on its target with Svelte's `mount`, so a page can mount the app several times, each instance with its own state. The adapter runs Svelte's effects at once (`flushSync`): the app is on the page when `mount` returns.

`mariner-fe/navigator/svelte` imports `svelte`, which your app has installed: `svelte` is an optional peer dependency of `mariner-fe`, needed only by Svelte apps. `sail create --framework svelte` writes such an app.

Part of the adapter is Svelte source: Mariner's root component (an error boundary around your app), [`MarinerIsland`](#islands-inside-the-app) and [`HelmLink`](#lighthouse-and-helm) ship as `.svelte` files, which your app's Svelte compiles with your components. Your Mariner config includes the Svelte plugin:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineMarinerConfig({
  mariner: 'my-svelte-app',
  plugins: [svelte()],
})
```

## Mounting

Mount with a CSS selector (or an element), as for any navigator. `mount` returns the instance's handle:

```ts
const lantern = navigator.mount('#lantern', { title: 'Hello' })

lantern.update({ title: 'Hello again' }) // the component gets the new props
lantern.unmount() // the app removed, the target emptied
```

A string is always a selector: `navigator.mount('lantern')` looks for a `<lantern>` element. When nothing matches, `mount` throws `mariner: no element matches the mount target "lantern"`.

## Props

The component receives the props through `$props()`. `update` replaces them as a whole (a prop left out is gone) and the component keeps its state:

```svelte
<!-- src/App.svelte -->
<script lang="ts">
  let { title = 'my-app' }: { title?: string } = $props()
  let count = $state(0)
</script>

<section class="my-app">
  <h1>{title}</h1>
  <button type="button" onclick={() => count++}>count is {count}</button>
</section>
```

The navigator's props are the component's (`Navigator<{ title?: string }>` here). Give them explicitly with `createSvelteNavigator<{ title?: string }>(App)`. Other apps get them in `.mariner/mariner.d.ts`: [type generation](./type-generation) reads each `.svelte` file's `$props()` annotation with your app's `svelte/compiler`. A `$props()` with no type gives `Record<string, any>`, a component with no `$props()` `Record<string, never>`; a generic component (`generics="…"`) is typed as `Record<string, any>` too.

The adapter's options are `name`, the app's name in errors, measures and [Lighthouse](./lighthouse)'s and [Helm](./helm)'s bindings (inside a `<mariner-island>`, the island's `name` when you leave it out), and `context`, a `Map` of contexts every mount starts with (`getContext(key)` in your components):

```ts
createSvelteNavigator(App, { name: 'lantern', context: new Map([['theme', 'dark']]) })
```

## Errors

The adapter renders the component inside an error boundary of its own (`<svelte:boundary>`). A render, effect or lifecycle error unmounts the app, puts back what the target held before `mount`, and dispatches a `mariner:error` event on the target (phase `mount` for the first render, `render` after it). A boundary of your own inside the app still catches first. See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

## HMR

Hot updates work through `@sveltejs/vite-plugin-svelte`. An edited component is made again in place, with no page load: the props the adapter gives it stay, its own `$state` starts over (Svelte 5's hot updates recreate the component; Preact's and React's keep the state). No preamble is needed on the host page, and several Svelte apps on one page update independently.

## Sharing Svelte

Leave Svelte out of `shared`: each app bundles the Svelte it was compiled with. Compiled components call Svelte's internal modules (`svelte/internal/client`), which change between minor versions, so an app must run the Svelte that compiled it, and Mariner shares one build per major version. `sail create` does not offer to share it.

## Lighthouse and Helm

`mariner-fe/lighthouse/svelte` and `mariner-fe/helm/svelte` are the bindings, with the names of Vue's and React's: `useLighthouse(key, select?)` and `useLighthouseEvent(name, listener)`; `useHelm`, `useHelmNavigate`, `useLeaveGuard` and `HelmLink`. Call them while the component initialises (in its `<script>`). `useLighthouse` and `useHelm` return an object whose `current` Svelte tracks wherever you read it (markup, `$derived`, `$effect`); the subscription lasts while something reads it. They take the app's name from the adapter.

```svelte
<script lang="ts">
  import { useLighthouse } from 'mariner-fe/lighthouse/svelte'
  import { HelmLink } from 'mariner-fe/helm/svelte'

  const count = useLighthouse('cart', (items) => items.length)
</script>

<HelmLink to="orders:cart">{count.current} in the cart</HelmLink>
```

The build records which beacons an app reads and defines from its compiled components, as for any app ([`sail check`](./check)). Helm's route checks read the routes and the links in your components' `<script>` blocks (`useHelm('orders:order')`, a handle's `href`), not the `HelmLink` tags of their markup: `sail check` does not check those.

## Islands Inside the App

`MarinerIsland` (from the adapter's entry) renders a `<mariner-island>` of another app among your own elements, client-only, as in [Islands Inside an App](./islands#islands-inside-an-app): the app owns the element and its attributes, the island runtime its children. It takes `class` for the element:

```svelte
<script lang="ts">
  import { MarinerIsland } from 'mariner-fe/navigator/svelte'
</script>

<MarinerIsland name="cart" props={{ currency: 'EUR' }} fallback="Loading the cart…" class="cart" />
```

## Server Rendering

With server rendering (`ssr: true`, experimental), a server build uses `mariner-fe/navigator/svelte/server`, the same `createSvelteNavigator` with `render`, in place of the browser entry: `navigator.ts` stays as it is. It renders with `render` from `svelte/server` (its server build of your components and of Svelte itself); a component's scoped styles go into the app's CSS file, which the page links. It needs Svelte 5.20 or later (`sail doctor` fails an older one).

In the browser, `hydrate` adopts the server's HTML with Svelte's `hydrate`. `$props.id()` counts from `S-{id}` with the island's `id` on the server and in the browser (`S-shop-1-s1`), so two islands of the app give other ids and each hydrates with its own. HTML Svelte cannot take (other elements than the component renders) is thrown away and the app mounted again in its place: a `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'`, and the app runs on. Svelte corrects some differences without a word, such as other text or another `{#if}` branch than the server rendered. See [Server Rendering](./server-rendering).

## Type Checking

TypeScript checks `navigator.ts` and your `.ts` files (`sail create` writes a `typecheck` script with `tsc --noEmit`), not the inside of `.svelte` files: `svelte-check` supports TypeScript 5 and 6, and Mariner's workspace runs TypeScript 7. With TypeScript 5 or 6 in your app, add `svelte-check` to check them.

## Cross-App Imports

Use the `navigator:` prefix to import exports from other microfrontends, as in any app:

```ts
import { someUtil } from 'navigator:shared'
```

## Full Example

```svelte
<!-- src/App.svelte -->
<script lang="ts">
  let { name = 'Svelte' }: { name?: string } = $props()
</script>

<div>Hello from {name}</div>
```

```ts
// navigator.ts
import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'
import App from './src/App.svelte'

export const navigator = createSvelteNavigator(App)
```

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineMarinerConfig({
  mariner: 'my-svelte-app',
  plugins: [svelte()],
})
```

```html
<div id="my-svelte-app"></div>
<script type="module">
  import { navigator } from 'http://localhost:3000/my-svelte-app/navigator.js'
  navigator.mount('#my-svelte-app', { name: 'Mariner' })
</script>
```
