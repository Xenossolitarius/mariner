# Preact Guide

A Preact app becomes a Mariner app with two small files beside it: a config with its name, and a **navigator**, which says how a page starts the app. Your components stay ordinary Preact components. It needs Preact 11 and Preact's Vite plugin, `@preact/preset-vite`.

<Diagram label="The app has three files: src/App.tsx is your component, navigator.ts says how a page starts it, and mariner.config.ts has its name. Mariner makes one module of them, and a tag puts the app on a page.">
  <Flow>
    <div class="m-column" style="min-width: 150px">
      <Box kind="help" title="src/App.tsx" note="your component" />
      <Box kind="file" title="navigator.ts" note="how a page starts it" />
      <Box kind="file" title="mariner.config.ts" note="its name and plugins" />
    </div>
    <Arrow />
    <Box kind="mariner" title="One module" note="navigator.js" />
    <Arrow label="one tag" />
    <PageSketch><Box kind="help" title="my-preact-app" note="Preact" /></PageSketch>
  </Flow>
</Diagram>

## What You Need

Preact 11 and its Vite preset, which needs `@babel/core` 7 beside it:

::: code-group

```bash [pnpm]
pnpm add preact
pnpm add -D mariner-fe vite @preact/preset-vite @babel/core@7
```

```bash [npm]
npm install preact
npm install -D mariner-fe vite @preact/preset-vite @babel/core@7
```

:::

Or let `sail create my-preact-app --framework preact` write the whole app, with the files below.

## The Smallest App

A component:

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

The navigator, which hands it to Mariner:

```ts
// navigator.ts
import { createPreactNavigator } from 'mariner-fe/navigator/preact'
import { App } from './src/App'

export const navigator = createPreactNavigator(App)
```

And the config, with the app's name and its Vite plugins:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import preact from '@preact/preset-vite'

export default defineMarinerConfig({
  mariner: 'my-preact-app',
  plugins: [preact()],
})
```

Start it with `sail dev` and open `http://localhost:3000/_preview/my-preact-app`: the app alone, with a panel to change its props. On a page of your own, an [island](./islands) tag puts it there:

```html
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="my-preact-app" props='{"title":"Hello"}'>Loading…</mariner-island>
```

## Props and Updates

What the page gives the app arrives as Preact props. A tag has them in its `props`, as JSON. A script passes them to `mount`:

```js
import { navigator } from 'http://localhost:3000/my-preact-app/navigator.js'

const app = navigator.mount('#my-preact-app', { title: 'Hello' })

app.update({ title: 'Hello again' }) // new title, same count
app.unmount() // the app is removed
```

`update` renders the component again with the new props, and it keeps its state. Changing the tag's `props` does the same.

TypeScript reads the navigator's props from the component, so you write them once.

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
import { useLighthouse } from 'mariner-fe/lighthouse/preact'
import { HelmLink } from 'mariner-fe/helm/preact'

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

The first three are in `mariner-fe/lighthouse/preact`, the others in `mariner-fe/helm/preact`. They have the names and the behavior of Vue's and React's. To change shared state, call one of its actions: `lighthouse('cart').clear()`, with `lighthouse` from `mariner-fe/lighthouse`.

### Imports From Other Apps

An app can also use another app's code, such as a helper it exports from its `navigator.ts`:

```ts
import { someUtil } from 'navigator:shared'
```

This works in `sail dev` and in builds. See [Imports Between Apps](./virtual-modules).

## Islands Inside the App

`MarinerIsland` shows another app among your own elements. The other app loads and runs on its own, and follows the `props` you give it:

```tsx
import { MarinerIsland } from 'mariner-fe/navigator/preact'

export const Cart = () => (
  <MarinerIsland name="cart" props={{ currency: 'EUR' }} fallback="Loading the cart…" class="cart" />
)
```

`class` (or `className`) goes on the element. It runs in the browser only: the server sends the fallback. All its props: [Islands Inside an App](./islands#islands-inside-an-app).

## Server Rendering

A server can send the app's HTML with the page, so visitors see it before its code has loaded. This is experimental: it may change in a minor release.

Install `preact-render-to-string` 6.6 or later in the app, and set `ssr`:

```ts
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-preact-app',
  ssr: true,
  plugins: [preact()],
})
```

`sail create --framework preact --ssr` writes both, and `sail doctor` fails a Preact `ssr` app without the package.

`navigator.ts` stays as it is. Read the cargo inside a component, and keep `window` and `document` out of what renders. [Preparing an App](./ssr-apps) has the details, and [Server Rendering](./server-rendering) shows the servers that can render it.

## Hot Updates {#hmr}

An edited component renders again in place and keeps its state, through the preset (prefresh). Your page needs no extra script for it. An edit to `navigator.ts` or `cargo.ts` loads the page again.

## Advanced

### Instances and Mount Targets

Each `mount` renders the component into its target with Preact's `render`, so a page can mount the app several times, each instance with its own state. Preact renders at once: the app is on the page when `mount` returns. `unmount` removes the app's tree and leaves the target empty.

The target is a CSS selector or an element. A string is always a selector: `navigator.mount('my-preact-app')` looks for an `<my-preact-app>` element, not for `id="my-preact-app"`. When nothing matches, `mount` throws `mariner: no element matches the mount target "my-preact-app"`.

### Props Types

The navigator's props are the component's (`Navigator<{ title?: string }>` here). Give them yourself with `createPreactNavigator<{ title?: string }>(App)`. See [Typing Props](./navigators#typing-props).

### The Adapter's Options

It has one, `name`: another name in errors, measures and the [Lighthouse](./lighthouse) and [Helm](./helm) functions than [the app's own](./navigators#the-app-s-name), which the build gives.

### Errors

The adapter renders the component inside an error boundary of its own. A render, effect or lifecycle error unmounts the app, puts back what the target held before `mount`, and dispatches a `mariner:error` event on the target. Its phase is `mount` for the first render and `render` after it.

The handle's `ready` resolves once the first render is on the page, and rejects when it failed. So a component that throws on its first render inside an [island](./islands) gives only the error, with the fallback back. An error boundary of your own inside the app still catches first. See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

### Sharing Preact

Each app bundles its own copy, which is fine: the adapter renders with the Preact its app imports. `shared: ['preact']` in the apps' configs loads one Preact for every app that shares it instead, from `/_shared/preact@11/` (its `index`, `hooks` and `jsx-runtime` entries), in development and in builds. The adapter's own `preact` import is then the shared one too. See [Shared Dependencies](./shared-dependencies).

`preact` is an optional peer dependency of `mariner-fe`: only an app that imports `mariner-fe/navigator/preact` (which imports `preact` and `preact/hooks`) needs it.

### When the Functions Subscribe

Preact runs `useEffect` after the next frame. The Lighthouse and Helm functions subscribe and add their guards in layout effects, so an event or a navigation right after `mount` returns already reaches them. They take the app's name from the adapter.

### Several Preact Apps and Hot Updates

Several Preact apps on one page update independently. Prefresh keeps its runtime on one global, so `sail dev` gives each app's Vite server (or a shared fleet's) a global of its own.

### Rendering and Hydrating

A server build uses `mariner-fe/navigator/preact/server` in place of the browser entry: the same `createPreactNavigator`, with `render`. It renders with `renderToStringAsync`, so lazy and suspended parts resolve before the HTML is sent.

In the browser, Preact's `hydrate` takes over the server's HTML:

- **Ids.** `useId` counts from `P-{id}`, with the island's `id`, on the server and in the browser. Two islands of the app give different ids, and each hydrates with its own.
- **HTML that does not match.** When Preact has to create an element, because the server's HTML has none of its tag there, you get a `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'`, and the app runs on. Preact corrects other text without a word, and keeps the server's attributes.
