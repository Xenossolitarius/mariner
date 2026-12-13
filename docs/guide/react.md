# React Guide

A React app becomes a Mariner app with two small files beside it: a config with its name, and a **navigator**, which says how a page starts the app. Your components stay ordinary React components. One thing is particular to React: while you develop, the page loads [one more script](#hmr), which React's hot updates need.

<Diagram label="The app has three files: src/App.tsx is your component, navigator.ts says how a page starts it, and mariner.config.ts has its name. Mariner makes one module of them, and a tag puts the app on a page.">
  <Flow>
    <div class="m-column" style="min-width: 150px">
      <Box kind="orders" title="src/App.tsx" note="your component" />
      <Box kind="file" title="navigator.ts" note="how a page starts it" />
      <Box kind="file" title="mariner.config.ts" note="its name and plugins" />
    </div>
    <Arrow />
    <Box kind="mariner" title="One module" note="navigator.js" />
    <Arrow label="one tag" />
    <PageSketch><Box kind="orders" title="my-react-app" note="React" /></PageSketch>
  </Flow>
</Diagram>

## What You Need

React 18 or newer, and React's Vite plugin:

::: code-group

```bash [pnpm]
pnpm add react react-dom
pnpm add -D mariner-fe vite @vitejs/plugin-react
```

```bash [npm]
npm install react react-dom
npm install -D mariner-fe vite @vitejs/plugin-react
```

:::

Or let `sail create my-react-app --framework react` write the whole app, with the files below.

## The Smallest App

A component:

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

The navigator, which hands it to Mariner:

```ts
// navigator.ts
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './src/App'

export const navigator = createReactNavigator(App)
```

And the config, with the app's name and its Vite plugins:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

export default defineMarinerConfig({
  mariner: 'my-react-app',
  plugins: [react()],
})
```

Start it with `sail dev` and open `http://localhost:3000/_preview/my-react-app`: the app alone, with a panel to change its props. On a page of your own, an [island](./islands) tag puts it there:

```html
<!-- In development only, and first: React's hot updates need it -->
<script src="http://localhost:3000/importmap.js"></script>
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="my-react-app" props='{"title":"Hello"}'>Loading…</mariner-island>
```

## Props and Updates

What the page gives the app arrives as React props. A tag has them in its `props`, as JSON. A script passes them to `mount`:

```js
import { navigator } from 'http://localhost:3000/my-react-app/navigator.js'

const app = navigator.mount('#my-react-app', { title: 'Hello' })

app.update({ title: 'Hello again' }) // new title, same count
app.unmount() // the app is removed
```

`update` renders the component again with the new props, and it keeps its state. Changing the tag's `props` does the same.

TypeScript reads the navigator's props from the component, so you write them once.

## Providers and StrictMode

Wrap the app in a component of your own for `<StrictMode>`, a context provider or a router:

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

React Router and TanStack Router work as usual, on the page's history: make the router with `createHelmRouter`. See [React Router](./helm#react-router) and [TanStack Router](./helm#tanstack-router).

## Styles

Import a CSS file, as in any Vite app. A build puts the CSS into the app's JavaScript, which adds it to the page, so there is no stylesheet to link.

## Data From the Server

Data the app needs on every page comes from its **cargo**: a function in `cargo.ts` that runs on the server. It can call an API or read a database, and its secrets stay there.

```ts
// cargo.ts, beside navigator.ts
export const cargo = async () => ({
  greeting: 'Hello from the server',
})
```

```tsx
import { useCargo } from 'mariner-fe/navigator'

export function Greeting() {
  // null when the function failed
  const cargo = useCargo<{ greeting: string } | null>()
  return cargo && <p>{cargo.greeting}</p>
}
```

The function runs on each page load in `sail dev`, and once in `sail build` unless you pick another [cargo mode](./cargo#cargo-modes). Every instance of the app gets the same data. What differs from one place to the next is a [prop](#props-and-updates). See [Cargo](./cargo).

## Shared State and Links {#lighthouse-and-helm}

Apps on one page often need the same cart, or a link to each other's pages. [Lighthouse](./lighthouse) holds the state they share, and [Helm](./helm) is the page's router.

```tsx
import { useLighthouse } from 'mariner-fe/lighthouse/react'
import { HelmLink } from 'mariner-fe/helm/react'

export function Badge() {
  // Renders again when the count changes
  const count = useLighthouse('cart', (items) => items.length)
  return <HelmLink to="orders:cart">{count} in the cart</HelmLink>
}
```

`cart` is a piece of shared state (a **beacon**) and `orders:cart` is a page of the app `orders`. Each is defined by the app that owns it, and this app imports neither.

| Function                             | What it does                                                          |
| ------------------------------------ | --------------------------------------------------------------------- |
| `useLighthouse(key, select?)`        | The value, or what `select` takes from it                             |
| `useLighthousePending(key)`          | Whether one of its [tasks](./lighthouse#tasks-actions-that-wait) runs |
| `useLighthouseEvent(name, listener)` | Calls `listener` for each [event](./lighthouse#events) of that name   |
| `useHelm(route, select?)`            | The page's route, when it is this one: its params and data            |
| `useHelmNavigate()`                  | Gives you `navigate`, to go to a page from code                       |
| `useLeaveGuard(guard)`               | Asks before the visitor leaves the app's page                         |
| `<HelmLink to params>`               | A link to a route of any app                                          |

The first three are in `mariner-fe/lighthouse/react`, the others in `mariner-fe/helm/react`. To change shared state, call one of its actions: `lighthouse('cart').clear()`, with `lighthouse` from `mariner-fe/lighthouse`.

### Imports From Other Apps

An app can also use another app's code, such as a helper it exports from its `navigator.ts`:

```ts
import { someUtil } from 'navigator:shared'
```

This works in `sail dev` and in builds. See [Imports Between Apps](./virtual-modules).

## Islands Inside the App

`MarinerIsland` shows another app among your own elements. The other app loads and runs on its own, and follows the `props` you give it:

```tsx
import { MarinerIsland } from 'mariner-fe/navigator/react'

export const Cart = () => (
  <MarinerIsland name="cart" props={{ currency: 'EUR' }} fallback="Loading the cart…" className="cart" />
)
```

It runs in the browser only: the server sends the fallback. All its props: [Islands Inside an App](./islands#islands-inside-an-app).

## Server Rendering

A server can send the app's HTML with the page, so visitors see it before its code has loaded. This is experimental: it may change in a minor release.

```ts
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-react-app',
  ssr: true,
  plugins: [react()],
})
```

`navigator.ts` stays as it is. Read the cargo inside a component, and keep `window` and `document` out of what renders. [Preparing an App](./ssr-apps) has the details, and [Server Rendering](./server-rendering) shows the servers that can render it.

## Hot Updates {#hmr}

An edited component renders again in place and keeps its state, through `@vitejs/plugin-react`. An edit to `navigator.ts` or `cargo.ts` loads the page again.

In development, React needs a small script (Fast Refresh's preamble) on the page before any React app loads, and the app does not start without it. That holds for a tag and for your own script alike. `sail dev`'s [`importmap.js`](./dev-server#the-dev-import-map) brings it for every React app that runs, so load that file first:

```html
<script src="http://localhost:3000/importmap.js"></script>
```

A build needs none of this.

::: tip
No hot updates in your React app? Check that `@vitejs/plugin-react` is in the config's `plugins`, and that the page loads `importmap.js` first.
:::

## Advanced

### Instances and Mount Targets

Each `mount` creates a React root of its own (`createRoot`) and renders the component into it, so a page can mount the app several times, each instance with its own state. Mariner creates, renders and unmounts the roots for you (`unmount` calls `root.unmount()`).

The target is a CSS selector or an element. A string is always a selector: `navigator.mount('my-react-app')` looks for an `<my-react-app>` element, not for `id="my-react-app"`. When nothing matches, `mount` throws `mariner: no element matches the mount target "my-react-app"`.

React renders after `mount` returns. The handle's `ready` says when the app is there: it resolves at React's first commit, and rejects when that render fails. An [island](./islands) waits for it, so `mariner-island:mount` goes out once the app is on the page.

### Props Types

The navigator's props are the component's (`Navigator<{ title?: string }>` here). Give them yourself with `createReactNavigator<{ title?: string }>(App)`. See [Typing Props](./navigators#typing-props).

### The Adapter's Options

- `root`: options for every root it creates, such as `createReactNavigator(App, { root: { identifierPrefix: 'app3-' } })`. Each instance adds its target's `id` to `identifierPrefix`, so `useId` gives different ids in two islands of the app ([Ids](../api/navigator#ids)).
- `name`: another name in errors, measures and the [Lighthouse](./lighthouse) and [Helm](./helm) functions than [the app's own](./navigators#the-app-s-name), which the build gives.

### Errors

The adapter renders the component inside an error boundary of its own. A render or lifecycle error unmounts the app, puts back what the target held before `mount`, and dispatches a `mariner:error` event on the target. Its phase is `mount` before the first commit and `render` after it. React logs the error as usual.

React renders after `mount` returns, so the event comes after it. A component that throws on its first render inside an [island](./islands) gives only the error, with the island's fallback back. An error boundary of your own inside the app still catches first. See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

### Sharing React

Each app bundles its own React, so two apps can use two versions. `shared: ['react', 'react-dom']` in the apps' configs loads one copy for every app that shares it. See [Shared Dependencies](./shared-dependencies).

`react` and `react-dom` are optional peer dependencies of `mariner-fe`: only an app that imports `mariner-fe/navigator/react` needs them.

### The Preamble Without `importmap.js`

A page that cannot load `importmap.js` in development can have React's preamble written into it, before the app loads:

```html
<script type="module">
  import RefreshRuntime from 'http://localhost:3000/app3/@react-refresh'
  RefreshRuntime.injectIntoGlobalHook(window)
  window.$RefreshReg$ = () => {}
  window.$RefreshSig$ = () => (type) => type
  window.__vite_plugin_react_preamble_installed__ = true
</script>
```

It names one app (`app3`), and only that app gets its hot updates. With several React apps on the page, [load `importmap.js`](./dev-server#several-react-apps).

### Rendering and Hydrating

A server build uses `mariner-fe/navigator/react/server` in place of the browser entry: the same `createReactNavigator`, with `render`. In the browser, `hydrate` takes over the server's HTML.

A React Router app on `createHelmRouter` changes nothing either. On the server its router is the page view's, at the page's URL, and its loaders run once per page view. In the browser the router starts from their data, so no loader runs again before it hydrates. See [React Router on the server](./ssr-state-and-routes#react-router-on-the-server).
