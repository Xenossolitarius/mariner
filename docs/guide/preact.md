# Preact Guide

Mariner supports Preact microfrontends through the `createPreactNavigator` adapter. It needs Preact 11.

## Creating a Preact Navigator

Import `createPreactNavigator` from `mariner-fe/navigator/preact` and give it your root component:

```ts
// navigator.ts
import { createPreactNavigator } from 'mariner-fe/navigator/preact'
import { App } from './src/App'

export const navigator = createPreactNavigator(App)
```

Each `mount` renders the component into its target with Preact's `render`, so a page can mount the app several times, each instance with its own state. Preact renders at once: the app is on the page when `mount` returns.

`mariner-fe/navigator/preact` imports `preact` and `preact/hooks`, which your app has installed: `preact` is an optional peer dependency of `mariner-fe`, needed only by Preact apps. `sail create --framework preact` writes such an app.

## Mounting

Mount with a CSS selector (or an element), as for any navigator. `mount` returns the instance's handle:

```ts
const lamp = navigator.mount('#lamp', { title: 'Hello' })

lamp.update({ title: 'Hello again' }) // renders again with the new props
lamp.unmount() // the app's tree removed, the target emptied
```

A string is always a selector: `navigator.mount('lamp')` looks for a `<lamp>` element. When nothing matches, `mount` throws `mariner: no element matches the mount target "lamp"`.

## Props

The component receives the props as Preact props, and `update` renders it again with the new ones (state kept):

```tsx
// src/App.tsx
import { useState } from 'preact/hooks'

export function App({ title = 'my-app' }: { title?: string }) {
  const [count, setCount] = useState(0)

  return (
    <section class="my-app">
      <h1>{title}</h1>
      <button type="button" onClick={() => setCount(count + 1)}>
        count is {count}
      </button>
    </section>
  )
}
```

The navigator's props are the component's (`Navigator<{ title?: string }>` here). Give them explicitly with `createPreactNavigator<{ title?: string }>(App)`. See [Typing Props](./navigators#typing-props).

The adapter's one option is `name`, the app's name in errors, measures and [Lighthouse](./lighthouse)'s and [Helm](./helm)'s bindings: `createPreactNavigator(App, { name: 'lamp' })`. Inside a `<mariner-island>`, the island's `name` is used when you leave it out.

## Errors

The adapter renders the component inside an error boundary of its own. A render, effect or lifecycle error unmounts the app, puts back what the target held before `mount`, and dispatches a `mariner:error` event on the target (phase `mount` for the first render, `render` after it). The handle's `ready` resolves once the first render is on the page and rejects when it failed, so a [`<mariner-island>`](./islands) whose component throws on its first render gives only the error, with its fallback back. An error boundary of your own inside the app still catches first. See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

## HMR

Hot updates work through `@preact/preset-vite` (prefresh), so your Mariner config includes the Preact preset:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import preact from '@preact/preset-vite'

export default defineMarinerConfig({
  mariner: 'my-preact-app',
  plugins: [preact()],
})
```

An edited component renders again in place, its state kept. No preamble is needed on the host page. Several Preact apps on one page update independently: prefresh keeps its runtime on one global, and `sail dev` gives each app's Vite server (or shared fleet's) a global of its own.

The preset needs `@babel/core` 7 installed next to it (`sail create` adds both).

## Sharing Preact

`shared: ['preact']` in the apps' configs loads one Preact for every app that shares it, from `/_shared/preact@11/` (its `index`, `hooks` and `jsx-runtime` entries), in development and in builds. The adapter's own `preact` import is shared with the app's. Without it each app bundles its own copy, which is fine: each instance of the adapter renders with the Preact its app imports. See [Shared Dependencies](./shared-dependencies).

## Lighthouse and Helm

`mariner-fe/lighthouse/preact` and `mariner-fe/helm/preact` are the bindings, with the same names and behavior as Vue's and React's: `useLighthouse(key, select?)` and `useLighthouseEvent(name, listener)`; `useHelm`, `useHelmNavigate`, `useLeaveGuard` and `HelmLink`. They take the app's name from the adapter. Preact runs `useEffect` after the next frame, so they subscribe and add their guards in layout effects: an event emitted, or a navigation started, right after `mount` returns already reaches them.

```tsx
import { useLighthouse } from 'mariner-fe/lighthouse/preact'
import { HelmLink } from 'mariner-fe/helm/preact'

export function Badge() {
  const count = useLighthouse('cart', (items) => items.length)
  return <HelmLink to="orders:cart">{count} in the cart</HelmLink>
}
```

## Islands Inside the App

`MarinerIsland` (from the adapter's entry) renders a `<mariner-island>` of another app among your own elements, client-only, as in [Islands Inside an App](./islands#islands-inside-an-app): the app owns the element and its attributes, the island runtime its children. It takes `class` (or `className`) for the element:

```tsx
import { MarinerIsland } from 'mariner-fe/navigator/preact'

;<MarinerIsland name="cart" props={{ currency: 'EUR' }} fallback="Loading the cart…" class="cart" />
```

## Server Rendering

With server rendering (`ssr: true`, experimental), a server build uses `mariner-fe/navigator/preact/server`, the same `createPreactNavigator` with `render`, in place of the browser entry: `navigator.ts` stays as it is. It renders with `renderToStringAsync` from `preact-render-to-string` (6.6 or later: `sail doctor` fails a Preact `ssr` app without it, and `sail create --framework preact --ssr` installs it), so lazy and suspended parts resolve before the HTML is sent.

In the browser, `hydrate` adopts the server's HTML with Preact's `hydrate`. `useId` counts from `P-{id}` with the island's `id` on the server and in the browser, so two islands of the app give other ids and each hydrates with its own. An element Preact has to create, finding none of its tag in the server's HTML, is a `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'`, and the app runs on; Preact corrects other text without a word and keeps the server's attributes. See [Server Rendering](./server-rendering).

## Cross-App Imports

Use the `navigator:` prefix to import exports from other microfrontends, as in any app:

```tsx
import { someUtil } from 'navigator:shared'
```

## Full Example

```tsx
// src/App.tsx
export function App({ name = 'Preact' }: { name?: string }) {
  return <div>Hello from {name}</div>
}
```

```ts
// navigator.ts
import { createPreactNavigator } from 'mariner-fe/navigator/preact'
import { App } from './src/App'

export const navigator = createPreactNavigator(App)
```

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import preact from '@preact/preset-vite'

export default defineMarinerConfig({
  mariner: 'my-preact-app',
  plugins: [preact()],
})
```

```html
<div id="my-preact-app"></div>
<script type="module">
  import { navigator } from 'http://localhost:3000/my-preact-app/navigator.js'
  navigator.mount('#my-preact-app', { name: 'Mariner' })
</script>
```
