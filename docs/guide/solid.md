# Solid Guide

A Solid app becomes a Mariner app with two small files beside it: a config with its name, and a **navigator**, which says how a page starts the app. Your components stay ordinary Solid components. It needs Solid 2 and Solid's Vite plugin, which compiles your JSX.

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
    <PageSketch><Box kind="help" title="my-solid-app" note="Solid" /></PageSketch>
  </Flow>
</Diagram>

## What You Need

Solid 2 (`solid-js` and its DOM renderer `@solidjs/web`), and its Vite plugin, `@solidjs/vite-plugin` 3:

::: code-group

```bash [pnpm]
pnpm add solid-js @solidjs/web
pnpm add -D mariner-fe vite @solidjs/vite-plugin
```

```bash [npm]
npm install solid-js @solidjs/web
npm install -D mariner-fe vite @solidjs/vite-plugin
```

:::

A TypeScript app also sets `"jsx": "preserve"` and `"jsxImportSource": "@solidjs/web"` in its `tsconfig.json`.

Or let `sail create my-solid-app --framework solid` write the whole app, with the files below.

## The Smallest App

A component:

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

The navigator, which hands it to Mariner:

```ts
// navigator.ts
import { createSolidNavigator } from 'mariner-fe/navigator/solid'
import App from './src/App'

export const navigator = createSolidNavigator(App)
```

And the config, with the app's name and its Vite plugins:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import solid from '@solidjs/vite-plugin'

export default defineMarinerConfig({
  mariner: 'my-solid-app',
  plugins: [solid()],
})
```

Start it with `sail dev` and open `http://localhost:3000/_preview/my-solid-app`: the app alone, with a panel to change its props. On a page of your own, an [island](./islands) tag puts it there:

```html
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="my-solid-app" props='{"title":"Hello"}'>Loading…</mariner-island>
```

## Props and Updates

What the page gives the app arrives as Solid's `props` object. A tag has the props in its `props`, as JSON. A script passes them to `mount`:

```js
import { navigator } from 'http://localhost:3000/my-solid-app/navigator.js'

const app = navigator.mount('#my-solid-app', { title: 'Hello' })

app.update({ title: 'Hello again' }) // new title, same count
app.unmount() // the app is removed
```

`update` replaces the props as a whole (one you leave out is gone), and the component keeps its state. Changing the tag's `props` does the same.

Read a prop where it is shown, `props.title` in the JSX, a memo or an effect. That place then follows each `update`. Read in the component's body, a prop is only its first value, and Solid 2 warns about it in development ([more](#props-read-once)).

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
import { useLighthouse } from 'mariner-fe/lighthouse/solid'
import { HelmLink } from 'mariner-fe/helm/solid'

export default function Badge() {
  const count = useLighthouse('cart', (items) => items.length)
  return <HelmLink to="orders:cart">{count()} in the cart</HelmLink>
}
```

`cart` is a piece of shared state (a **beacon**) and `orders:cart` is a page of the app `orders`. Each is defined by the app that owns it, and this app imports neither.

Call the functions while the component runs. What they return is an accessor, as a signal's: what reads it (JSX, a memo, an effect) follows the value.

| Function                             | What it does                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| `useLighthouse(key, select?)`        | The value, or what `select` takes from it, as an accessor                             |
| `useLighthousePending(key)`          | Whether one of its [tasks](./lighthouse#tasks-actions-that-wait) runs, as an accessor |
| `useLighthouseEvent(name, listener)` | Calls `listener` for each [event](./lighthouse#events) of that name                   |
| `useHelm(route, select?)`            | The page's route, when it is this one: its params and data, as an accessor            |
| `useHelmNavigate()`                  | Gives you `navigate`, to go to a page from code                                       |
| `useLeaveGuard(guard)`               | Asks before the visitor leaves the app's page                                         |
| `<HelmLink to params>`               | A link to a route of any app                                                          |

The first three are in `mariner-fe/lighthouse/solid`, the others in `mariner-fe/helm/solid`. To change shared state, call one of its actions: `lighthouse('cart').clear()`, with `lighthouse` from `mariner-fe/lighthouse`.

Mariner has no Helm history for a Solid router. Give Helm the app's routes with [`defineRoutes`](./helm#without-a-router-defineroutes), and read them with `useHelm`.

### Imports From Other Apps

An app can also use another app's code, such as a helper it exports from its `navigator.ts`:

```ts
import { someUtil } from 'navigator:shared'
```

This works in `sail dev` and in builds. See [Imports Between Apps](./virtual-modules).

## Islands Inside the App

`MarinerIsland` shows another app among your own elements. The other app loads and runs on its own, and follows the `props` you give it:

```tsx
import { MarinerIsland } from 'mariner-fe/navigator/solid'

export const Cart = () => (
  <MarinerIsland name="cart" props={{ currency: 'EUR' }} fallback="Loading the cart…" class="cart" />
)
```

It runs in the browser only: the server sends the fallback. All its props: [Islands Inside an App](./islands#islands-inside-an-app).

## Server Rendering

A server can send the app's HTML with the page, so visitors see it before its code has loaded. This is experimental: it may change in a minor release.

Solid needs to know about it too: give its plugin `ssr: true` as well.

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

`sail create --framework solid --ssr` writes it, and `sail doctor` warns when the plugin's option is missing.

`navigator.ts` stays as it is. Read the cargo inside a component, and keep `window` and `document` out of what renders. [Preparing an App](./ssr-apps) has the details, and [Server Rendering](./server-rendering) shows the servers that can render it.

## Hot Updates {#hmr}

An edited component runs again in place, with no page load, through Solid's Vite plugin. Its props stay and its own signals start over. Your page needs no extra script, and several Solid apps on one page update independently. An edit to `navigator.ts` or `cargo.ts` loads the page again.

## Advanced

### Instances and Mount Targets

Each `mount` renders the component into its target with Solid's `render`, so a page can mount the app several times, each instance with its own state. The adapter applies Solid's updates at once (`flush`): the app is on the page when `mount` returns. `unmount` disposes the app and leaves the target empty.

The target is a CSS selector or an element. A string is always a selector: `navigator.mount('my-solid-app')` looks for an `<my-solid-app>` element, not for `id="my-solid-app"`. When nothing matches, `mount` throws `mariner: no element matches the mount target "my-solid-app"`.

### Props Read Once

Solid 2 warns in development about a prop read in the component's body, outside anything that tracks it (`STRICT_READ_UNTRACKED`). When you mean its first value only, read it there with `untrack`.

### Props Types

The navigator's props are the component's (`Navigator<{ title?: string }>` here). Give them yourself with `createSolidNavigator<{ title?: string }>(App)`. Other apps get them in `.mariner/mariner.d.ts` through [type generation](./type-generation), as for a React app.

### The Adapter's Options

It has one, `name`: another name in errors, measures and the [Lighthouse](./lighthouse) and [Helm](./helm) functions than [the app's own](./navigators#the-app-s-name), which the build gives.

### Errors

The adapter renders the component inside an error boundary of its own (Solid's `Errored`), because an error no boundary takes would stop Solid's reactivity for the whole page.

An error while the app starts puts back what the target held before `mount`, and dispatches a `mariner:error` event on the target with phase `mount`. A render, computation or effect error later has phase `render`, and the app comes off the page the same way. A boundary of your own inside the app still catches first. See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

### Sharing Solid

Leave Solid out of [`shared`](./shared-dependencies): each app bundles the Solid it was compiled with. Solid's compiled templates import `@solidjs/web`'s internal helpers, and a page with one Solid runs one reactive graph for every app on it. Each app's own copy keeps them apart. Two apps with their own Solid each handle their own events (Solid delegates them to the app's root). `sail create` does not offer to share it.

`solid-js` and `@solidjs/web` are optional peer dependencies of `mariner-fe`: only an app that imports `mariner-fe/navigator/solid` needs them.

### More on the Functions

- An accessor changes only when the value does (`Object.is`). With `select`, its result counts.
- Subscriptions and guards start once the component settled, and end with it.
- They take the app's name from the adapter.
- `HelmLink` renders an `<a>`. It takes the anchor's props except `href`, and `to`, `params`, `routes`, `replace` and `state`. Your `onClick` (a function, or Solid's `[handler, data]`) runs first.

### Rendering and Hydrating

A server build uses `mariner-fe/navigator/solid/server` in place of the browser entry: the same `createSolidNavigator`, with `render`. It renders with Solid's `renderToStream`, awaited whole, so its async parts and `Loading` boundaries are resolved. `useHead`'s tags are the result's `head`. The server build takes Solid's server builds of `solid-js` and `@solidjs/web`.

Solid compiles hydratable components only with its plugin's `ssr` option, in the browser build too, which is why the config has it. `sail doctor` fails an `ssr` app on a Solid before 2.

In the browser, Solid's `hydrate` takes over the server's HTML:

- **Ids.** The hydration keys and `createUniqueId()` count from `solid-{id}-`, with the island's `id`, on the server and in the browser (`solid-shop-1-0002`). Two islands of the app have different keys and ids, and each hydrates with its own.
- **HTML that does not match.** The app is rendered again in its place, you get a `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'`, and the app runs on. This happens when Solid leaves server HTML unclaimed (it has other elements than the app renders), when hydrating throws, and when the target holds no server HTML of Solid's.
- **Async data.** Solid writes no serialized data into the page (Mariner's renders leave its scripts out). What a component awaited on the server, it computes again while hydrating.

### Content Security Policy

Solid creates the nodes of a template from its HTML (`innerHTML` on a `<template>`), which a page requiring Trusted Types refuses unless the app gives Solid a policy. Make one in your navigator, and name it in the page's `trusted-types` directive next to `mariner`:

```ts
import { setTrustedTypesPolicy } from '@solidjs/web'

if (window.trustedTypes) setTrustedTypesPolicy(trustedTypes.createPolicy('solid', { createHTML: (html) => html }))
```

See [Content Security Policy](./csp).
