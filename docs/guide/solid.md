# Solid Guide

Mariner supports Solid microfrontends through the `createSolidNavigator` adapter. It needs Solid 2: `solid-js` and its DOM renderer `@solidjs/web` 2, compiled by `@solidjs/vite-plugin` 3.

## Creating a Solid Navigator

Import `createSolidNavigator` from `mariner-fe/navigator/solid` and give it your root component:

```ts
// navigator.ts
import { createSolidNavigator } from 'mariner-fe/navigator/solid'
import App from './src/App'

export const navigator = createSolidNavigator(App)
```

Each `mount` renders the component into its target with Solid's `render`, so a page can mount the app several times, each instance with its own state. The adapter applies Solid's updates at once (`flush`): the app is on the page when `mount` returns.

`mariner-fe/navigator/solid` imports `solid-js` and `@solidjs/web`, which your app has installed: both are optional peer dependencies of `mariner-fe`, needed only by Solid apps. `sail create --framework solid` writes such an app.

Your Mariner config includes Solid's plugin, which compiles your JSX:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import solid from '@solidjs/vite-plugin'

export default defineMarinerConfig({
  mariner: 'my-solid-app',
  plugins: [solid()],
})
```

A TypeScript app types its JSX with `@solidjs/web`'s: `"jsx": "preserve"` and `"jsxImportSource": "@solidjs/web"` in its `tsconfig.json` (`sail create` writes them).

## Mounting

Mount with a CSS selector (or an element), as for any navigator. `mount` returns the instance's handle:

```ts
const lantern = navigator.mount('#lantern', { title: 'Hello' })

lantern.update({ title: 'Hello again' }) // the component gets the new props
lantern.unmount() // the app disposed, the target emptied
```

A string is always a selector: `navigator.mount('lantern')` looks for a `<lantern>` element. When nothing matches, `mount` throws `mariner: no element matches the mount target "lantern"`.

## Props

The component receives the props as Solid's `props` object. `update` replaces them as a whole (a prop left out is gone) and the component keeps its state. Read a prop where it is shown (`props.title` in the JSX, a memo or an effect): that place follows each `update`. Solid 2 warns in development about a prop read in the component's body, outside anything that tracks it (`STRICT_READ_UNTRACKED`); read it there with `untrack` when you mean its first value only:

```tsx
// src/App.tsx
import { createSignal } from 'solid-js'

export default function App(props: { title?: string }) {
  const [count, setCount] = createSignal(0)
  return (
    <section class="my-app">
      <h1>{props.title ?? 'my-app'}</h1>
      <button type="button" onClick={() => setCount((n) => n + 1)}>
        count is {count()}
      </button>
    </section>
  )
}
```

The navigator's props are the component's (`Navigator<{ title?: string }>` here). Give them explicitly with `createSolidNavigator<{ title?: string }>(App)`. Other apps get them in `.mariner/mariner.d.ts` through [type generation](./type-generation), as for a React app.

The adapter's option is `name`, the app's name in errors, measures and [Lighthouse](./lighthouse)'s and [Helm](./helm)'s bindings (inside a `<mariner-island>`, the island's `name` when you leave it out):

```ts
createSolidNavigator(App, { name: 'lantern' })
```

## Errors

The adapter renders the component inside an error boundary of its own (Solid's `Errored`): an error no boundary takes would stop Solid's reactivity for the whole page. An error while the app starts puts back what the target held before `mount` and dispatches a `mariner:error` event on the target (phase `mount`); a render, computation or effect error later is phase `render`, and the app comes off the page the same way. A boundary of your own inside the app still catches first. See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

## HMR

Hot updates work through `@solidjs/vite-plugin` (Solid's refresh is built in). An edited component runs again in place, with no page load and no new mount of the island: the props the adapter gives it stay, its own signals start over. No preamble is needed on the host page, and several Solid apps on one page update independently.

## Sharing Solid

Leave Solid out of `shared`: each app bundles the Solid it was compiled with. Solid's compiled templates import `@solidjs/web`'s internal helpers, and a page with one Solid runs one reactive graph for every app on it; each app's own copy keeps them apart. Two apps with their own Solid each handle their own events (Solid delegates them to the app's root). `sail create` does not offer to share it.

## Lighthouse and Helm

`mariner-fe/lighthouse/solid` and `mariner-fe/helm/solid` are the bindings, with the names of the other frameworks': `useLighthouse(key, select?)` and `useLighthouseEvent(name, listener)`; `useHelm`, `useHelmNavigate`, `useLeaveGuard` and `HelmLink`. Call them while the component runs. `useLighthouse` and `useHelm` return an accessor, as a signal does: what reads it (JSX, a memo, an effect) follows the value, only when it changes (`Object.is`; with `select`, its result). The subscriptions and guards start once the component settled and end with it. They take the app's name from the adapter.

```tsx
import { useLighthouse } from 'mariner-fe/lighthouse/solid'
import { HelmLink } from 'mariner-fe/helm/solid'

export default function Badge() {
  const count = useLighthouse('cart', (items) => items.length)
  return <HelmLink to="orders:cart">{count()} in the cart</HelmLink>
}
```

`HelmLink` renders an `<a>` with the anchor's props (but `href`), `to`, `params`, `routes`, `replace` and `state`; your `onClick` (a function, or Solid's `[handler, data]`) runs first.

Mariner has no Helm history for a Solid router: give Helm the app's routes with `defineRoutes` and read them with these bindings (see [Helm](./helm)).

## Islands Inside the App

`MarinerIsland` (from the adapter's entry) renders a `<mariner-island>` of another app among your own elements, client-only, as in [Islands Inside an App](./islands#islands-inside-an-app): the app owns the element and its attributes, the island runtime its children. It takes `class` for the element:

```tsx
import { MarinerIsland } from 'mariner-fe/navigator/solid'

export const Cart = () => (
  <MarinerIsland name="cart" props={{ currency: 'EUR' }} fallback="Loading the cart…" class="cart" />
)
```

## Server Rendering

With server rendering (`ssr: true`, experimental), a server build uses `mariner-fe/navigator/solid/server`, the same `createSolidNavigator` with `render`, in place of the browser entry: `navigator.ts` stays as it is. It renders with Solid's `renderToStream`, awaited whole (its async parts and `Loading` boundaries resolved); `useHead`'s tags are the result's `head`. The server build takes Solid's server builds of `solid-js` and `@solidjs/web`.

Solid compiles hydratable components only with its plugin's `ssr` option, in the browser build too: an `ssr` app's config says `solid({ ssr: true })` (`sail create --framework solid --ssr` writes it; `sail doctor` warns about an `ssr` Solid app whose plugin is made without it, and fails one on a Solid before 2).

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import solid from '@solidjs/vite-plugin'

export default defineMarinerConfig({
  mariner: 'my-solid-app',
  ssr: true,
  plugins: [solid({ ssr: true })],
})
```

In the browser, `hydrate` adopts the server's HTML with Solid's `hydrate`. The hydration keys and `createUniqueId()` count from `solid-{id}-` with the island's `id` on the server and in the browser (`solid-shop-1-0002`), so two islands of the app have other keys and ids, and each hydrates with its own. Server HTML Solid does not claim once its hydration ended (other elements than the app renders), a hydration that throws, or a target holding no server HTML of Solid's is rendered again in its place: a `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'`, and the app runs on. Solid writes no serialized data into the page (Mariner's renders leave its scripts out): what a component awaited on the server it computes again while hydrating. See [Server Rendering](./server-rendering).

## Content Security Policy

Solid creates the nodes of a template from its HTML (`innerHTML` on a `<template>`), which a page requiring Trusted Types refuses unless the app gives Solid a policy. Make one in your navigator, and name it in the page's `trusted-types` directive next to `mariner`:

```ts
import { setTrustedTypesPolicy } from '@solidjs/web'

if (window.trustedTypes) setTrustedTypesPolicy(trustedTypes.createPolicy('solid', { createHTML: (html) => html }))
```

## Cross-App Imports

Use the `navigator:` prefix to import exports from other microfrontends, as in any app:

```ts
import { someUtil } from 'navigator:shared'
```

## Full Example

```tsx
// src/App.tsx
export default function App(props: { name?: string }) {
  return <div>Hello from {props.name ?? 'Solid'}</div>
}
```

```ts
// navigator.ts
import { createSolidNavigator } from 'mariner-fe/navigator/solid'
import App from './src/App'

export const navigator = createSolidNavigator(App)
```

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import solid from '@solidjs/vite-plugin'

export default defineMarinerConfig({
  mariner: 'my-solid-app',
  plugins: [solid()],
})
```

```html
<div id="my-solid-app"></div>
<script type="module">
  import { navigator } from 'http://localhost:3000/my-solid-app/navigator.js'
  navigator.mount('#my-solid-app', { name: 'Mariner' })
</script>
```
