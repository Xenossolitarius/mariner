# React Guide

Mariner supports React microfrontends through the `createReactNavigator` adapter.

## Creating a React Navigator

Import `createReactNavigator` from `mariner-fe/navigator/react` and give it your root component:

```ts
// navigator.ts
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './src/App'

export const navigator = createReactNavigator(App)
```

Each `mount` creates its own React root (`createRoot`) and renders the component into it, so a page can mount the app several times, each instance with its own state. Mariner creates, renders and unmounts the roots for you.

`mariner-fe/navigator/react` imports `react` and `react-dom/client`, which your app has installed: both are optional peer dependencies of `mariner-fe`, needed only by React apps.

## Mounting

Mount with a CSS selector (or an element), as for any navigator. `mount` returns the instance's handle:

```ts
const app3 = navigator.mount('#app3', { title: 'Hello' })

app3.update({ title: 'Hello again' }) // renders again with the new props
app3.unmount() // root.unmount()
```

`navigator.mount('app3')` looks for an `<app3>` element, not for `id="app3"`: a string is always a selector. When nothing matches, `mount` throws `mariner: no element matches the mount target "app3"`.

## Props

The component receives the props as React props, and `update` renders it again with the new ones (state kept):

```tsx
// src/App.tsx
import { useState } from 'react'

export function App({ title = 'my-app' }: { title?: string }) {
  const [count, setCount] = useState(0)

  return (
    <section>
      <h1>{title}</h1>
      <button type="button" onClick={() => setCount(count + 1)}>
        count is {count}
      </button>
    </section>
  )
}
```

The navigator's props are the component's (`Navigator<{ title?: string }>` here). Give them explicitly with `createReactNavigator<{ title?: string }>(App)`. See [Typing Props](./navigators#typing-props).

## StrictMode and Providers

The adapter renders the component as it is. For `<StrictMode>`, context providers or a router, wrap it in a component of your own:

```tsx
// src/main-navigator.tsx
import { StrictMode } from 'react'
import App, { type AppProps } from './App'
import './index.css'

export const NavigatorApp = (props: AppProps) => (
  <StrictMode>
    <App {...props} />
  </StrictMode>
)
```

```ts
// navigator.ts
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { NavigatorApp } from './src/main-navigator'

export const navigator = createReactNavigator(NavigatorApp)
```

Options for every root it creates go in `root`: `createReactNavigator(App, { root: { identifierPrefix: 'app3-' } })`. Each instance adds its target's `id` to `identifierPrefix`, so two islands of the app give other `useId`s ([Ids](../api/navigator#ids)).

## Errors

The adapter renders the component inside an error boundary of its own. A render or lifecycle error unmounts the app, puts back what the target held before `mount`, and dispatches a `mariner:error` event on the target (phase `mount` before the first commit, `render` after it); React logs the error as usual. React renders after `mount` returns, so the event comes after it. The handle's `ready` says when the first render is on the page: it resolves at React's first commit and rejects when that render fails. A [`<mariner-island>`](./islands) waits for it, so `mariner-island:mount` goes out only once the app is on the page, and a component that throws on its first render gives only the error, with the island's fallback back. An error boundary of your own inside the app still catches first. See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

## HMR and the Refresh Preamble

Hot Module Replacement works through `@vitejs/plugin-react`, so your Mariner config must include the React plugin:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

export default defineMarinerConfig({
  mariner: 'my-react-app',
  plugins: [react()],
})
```

In development, a host page that loads a React app needs React Fast Refresh's preamble before the app loads, for a plain `mount` and for an [island](./islands#react-apps-in-development) alike:

```html
<script type="module">
  import RefreshRuntime from 'http://localhost:3000/app3/@react-refresh'
  RefreshRuntime.injectIntoGlobalHook(window)
  window.$RefreshReg$ = () => {}
  window.$RefreshSig$ = () => (type) => type
  window.__vite_plugin_react_preamble_installed__ = true
</script>
```

A build needs no preamble.

::: tip
If HMR is not working in your React app, verify that `@vitejs/plugin-react` is included in your config's `plugins` array, and that the host page loads the preamble first.
:::

## Server Rendering

With server rendering (`ssr: true`, experimental), a server build uses `mariner-fe/navigator/react/server`, the same `createReactNavigator` with `render`, in place of the browser entry: `navigator.ts` stays as it is, and `hydrate` adopts the server's HTML in the browser ([Server Rendering](./server-rendering)). A React Router app on `createHelmRouter` changes nothing either: on the server its router is the page view's, at the page's URL, its loaders run once per page view, and in the browser the router starts from their data, so no loader runs again before it hydrates ([React Router on the server](./ssr-state-and-routes#react-router-on-the-server)).

## Cross-App Imports

Cross-app imports work identically to Vue apps. Use the `navigator:` prefix to import exports from other microfrontends:

```tsx
import { someUtil } from 'navigator:shared'
```

These virtual modules are resolved by Mariner in both dev and build modes.

## Full Example

```tsx
// src/App.tsx
export function App({ name = 'React' }: { name?: string }) {
  return <div>Hello from {name}</div>
}
```

```ts
// navigator.ts
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './src/App'

export const navigator = createReactNavigator(App)
```

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

export default defineMarinerConfig({
  mariner: 'my-react-app',
  plugins: [react()],
})
```

```html
<!-- In dev, the refresh preamble (above) comes first -->
<div id="my-react-app"></div>
<script type="module">
  import { navigator } from 'http://localhost:3000/my-react-app/navigator.js'
  navigator.mount('#my-react-app', { name: 'Mariner' })
</script>
```
