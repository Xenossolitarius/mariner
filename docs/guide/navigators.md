# Navigators

A **navigator** is how a page starts your app. It is one small file beside the app's config, usually with one line in it: which component to show.

<Diagram label="The catalog’s component goes into its navigator. The navigator has three functions a page can call: mount puts the app on the page, update gives it new props, unmount takes it away.">
  <Flow>
    <Box kind="catalog" title="Your component" note="src/App" />
    <Arrow />
    <Box kind="mariner" title="navigator.ts">
      <span class="note"><code>mount</code> puts it on the page<br /><code>update</code> gives it new props<br /><code>unmount</code> takes it away</span>
    </Box>
    <Arrow />
    <PageSketch header="none" orders="none" />
  </Flow>
</Diagram>

There is an adapter for each framework, so the file looks the same everywhere:

::: code-group

```ts [Vue]
// navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

export const navigator = createVueNavigator(App)
```

```ts [React]
// navigator.ts
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './src/App'

export const navigator = createReactNavigator(App)
```

```ts [Preact]
// navigator.ts
import { createPreactNavigator } from 'mariner-fe/navigator/preact'
import { App } from './src/App'

export const navigator = createPreactNavigator(App)
```

```ts [Svelte]
// navigator.ts
import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'
import App from './src/App.svelte'

export const navigator = createSvelteNavigator(App)
```

```ts [Solid]
// navigator.ts
import { createSolidNavigator } from 'mariner-fe/navigator/solid'
import App from './src/App'

export const navigator = createSolidNavigator(App)
```

```ts [Lit]
// navigator.ts
// The adapter first: it installs Lit's hydration support, which must come before Lit
import { createLitNavigator } from 'mariner-fe/navigator/lit'
import { App } from './src/App'

export const navigator = createLitNavigator(App)
```

```ts [Plain JavaScript]
// navigator.ts
import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'

export const navigator = defineNavigator<{ title?: string }>({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    const title = document.createElement('h1')
    element.replaceChildren(title)

    const update = (next: { title?: string }) => {
      title.textContent = next.title ?? 'Hello'
    }
    update(props)
    return { update, unmount: () => element.replaceChildren() }
  },
})
```

:::

::: warning
`navigator.ts` (or `.js`) must be in the same folder as `mariner.config.ts`. Mariner finds it there and nowhere else.
:::

## Mounting, Updating and Unmounting

Give `mount` an element, by a CSS selector or the element itself, and the props:

```html
<div id="app1"></div>
<script type="module">
  import { navigator } from '/app1/navigator.js'

  const app1 = navigator.mount('#app1', { title: 'Hello' })

  // Later: new props (the app keeps its state)
  app1.update({ title: 'Hello again' })

  // When the app is no longer needed: remove it and release it
  app1.unmount()
</script>
```

Or let a tag do all of that, with no script of your own: `<mariner-island name="app1" props='{"title":"Hello"}'></mariner-island>`. See [Islands](./islands).

### The Same App Twice

Mount a navigator twice and you have two apps, each with its own state:

```html
<div id="first"></div>
<div id="second"></div>

<script type="module">
  import { navigator } from '/app1/navigator.js'

  const first = navigator.mount('#first', { title: 'First' })
  const second = navigator.mount('#second', { title: 'Second' })
</script>
```

What the app's module holds is shared by its instances: module-level state, a Pinia store from `navigator:shared`, and the [cargo](./cargo) data, which `useCargo()` reads once for the module.

### Several Apps

Load the navigators together and mount each in its place:

```html
<div id="app1"></div>
<div id="app2"></div>
<div id="app3"></div>

<script type="module">
  const [{ navigator: nav1 }, { navigator: nav2 }, { navigator: nav3 }] = await Promise.all([
    import('/app1/navigator.js'),
    import('/app2/navigator.js'),
    import('/app3/navigator.js'),
  ])

  nav1.mount('#app1')
  nav2.mount('#app2')
  nav3.mount('#app3') // a selector for every adapter, React included
</script>
```

### From Another App

An app can mount another one through its [virtual module](./virtual-modules), with the props [type generation](./type-generation) gives it:

```ts
import { navigator as app3 } from 'navigator:app3'

const widget = app3.mount('#widget', { title: 'Embedded' })
```

Or render an island of it, with no import: [Islands Inside an App](./islands#islands-inside-an-app) (`MarinerIsland` for Vue, React, Preact, Svelte, Solid and Lit, `islandHtml` for plain JavaScript). An island loads the other app on its own, client-only, and is how an `ssr` app shows another app.

## Typing Props

The navigator takes its types from the component, so there is nothing to write twice:

```ts
// app1/navigator.ts
import { createVueNavigator, type NavigatorProps } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

// App.vue's props: defineProps<{ title?: string }>()
export const navigator = createVueNavigator(App)

export type App1Props = NavigatorProps<typeof navigator>
```

`NavigatorProps<typeof navigator>` gives them to your own code. [`sail generate`](./type-generation) gives them to the other apps and to [islands](./islands#typed-islands): it writes them into `.mariner/mariner.d.ts`, as `navigator: Navigator<{ readonly title?: string }>` for `navigator:app1`.

Where each framework's types come from, and what to do when TypeScript cannot see them: [Props Types per Framework](#props-types-per-framework).

## Errors and Fallbacks

An app that fails should cost the page that app, not the page. The adapters see to it:

- **Its place shows what was there before.** Whatever the element held when you called `mount`, a "Loading…" line or a skeleton, comes back when the first render fails.
- **You hear about it.** Every error is a `mariner:error` event on the element. It bubbles, so one listener on `document` hears every app.
- **Your script goes on.** `mount` throws only when its selector matches nothing.

```html
<div id="app1"><p>The offers are loading…</p></div>

<script type="module">
  import { navigator } from '/app1/navigator.js'

  document.addEventListener('mariner:error', (event) => {
    const { app, instance, phase, error } = event.detail
    console.warn(`${app} #${instance} failed (${phase})`, error)
  })

  navigator.mount('#app1', { title: 'Offers' }) // if App throws, #app1 shows the paragraph again
</script>
```

What the event says in each case: [Error Phases](#error-phases).

## Sharing Code With Other Apps

A navigator can export more than `navigator`. Other apps can [import](./virtual-modules) whatever it exports:

```ts
// shared/navigator.ts
import { createPinia, defineStore } from 'pinia'

export const pinia = createPinia()

export const useCounter = defineStore('counter', {
  state: () => ({ counter: 0 }),
  actions: {
    update() {
      this.counter++
    },
  },
})
```

In another app:

```ts
import { pinia, useCounter } from 'navigator:shared'
```

### Headless Apps

Not every app renders UI. An app that exists only to share stores, data or utilities with the others can leave `navigator` out, as the `shared` app above does: it only needs to export something. Nothing can mount it then (an island naming it reports a `navigator` error).

```ts
// shared/navigator.ts
import { createPinia } from 'pinia'

export const pinia = createPinia()
export const API_BASE = 'https://api.example.com'
```

### Cargo Exports

You can also export cargo data for other apps to consume:

```ts
// app1/navigator.ts
import { useCargo } from 'mariner-fe/navigator'
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

export const cargo = useCargo<{ apiUrl: string }>()
export const navigator = createVueNavigator(App)
```

```ts
// app2/navigator.ts
import { cargo } from 'navigator:app1'
// cargo?.apiUrl is available here
```

## Advanced

### The Navigator Contract

Every navigator has this shape (contract v2):

```ts
type Navigator<Props extends object = AnyProps> = {
  mount(target: string | Element, props?: Props): MountedNavigator<Props>
}

type MountedNavigator<Props extends object = AnyProps> = {
  update(props: Props): void
  unmount(): void
  /** Optional: settles once the first render is on the page (see below) */
  ready?: Promise<void>
}

type AnyProps = Record<string, unknown>
```

- `mount(target, props)` renders one instance of the app into `target` and returns that instance's handle. `target` is a CSS selector (`'#app1'`, `'.sidebar [data-app]'`) or an element. A string is always a selector: `'app1'` looks for an `<app1>` element, not for `id="app1"`. When nothing matches, `mount` throws `mariner: no element matches the mount target "#app1"`.
- `update(props)` gives that instance new props. They replace the current props as a whole (a key left out is gone, as with a React re-render), and the app keeps its state: it is never mounted again.
- `unmount()` removes that instance from its element and releases it. Calling it again does nothing, and so does `update` after it.

Mounting again renders another instance: one page can show the same app several times, each with its own state.

A navigator may also have `render` and `hydrate`, for [server rendering](#server-rendering-experimental) (experimental): `render(props)` gives the app's HTML on a server, `hydrate(target, props)` starts the app on that HTML in the browser. Both are optional.

#### When the First Render Is on the Page

`mount` returns its handle at once, and a framework may render after that: React does, Vue does not. A handle can say when its first render is on the page with an optional `ready` promise: it resolves once the first render is committed (or the instance was unmounted first) and rejects with the error when the first render failed. `createReactNavigator` gives one; `createVueNavigator` needs none (its first render runs inside `mount`); a hand-written navigator may leave it out. A [`<mariner-island>`](./islands#events-and-errors) waits for `ready` before it dispatches `mariner-island:mount`, so an app whose first render fails never says it mounted.

All the types come from `mariner-fe/navigator`, along with [`NavigatorProps`](#typing-props), [`defineNavigator`](#plain-javascript-and-other-frameworks) and [`resolveTarget`](#plain-javascript-and-other-frameworks). See the [Navigator API](../api/navigator).

### Framework Adapters

Mariner ships six adapters that turn a component into a navigator, each in its own entry:

| Adapter                 | Import                        | Needs                              |
| ----------------------- | ----------------------------- | ---------------------------------- |
| `createVueNavigator`    | `mariner-fe/navigator/vue`    | `vue` (3.3 or newer)               |
| `createReactNavigator`  | `mariner-fe/navigator/react`  | `react`, `react-dom` (18 or newer) |
| `createPreactNavigator` | `mariner-fe/navigator/preact` | `preact` (11)                      |
| `createSvelteNavigator` | `mariner-fe/navigator/svelte` | `svelte` (5)                       |
| `createSolidNavigator`  | `mariner-fe/navigator/solid`  | `solid-js`, `@solidjs/web` (2)     |
| `createLitNavigator`    | `mariner-fe/navigator/lit`    | `lit` (3), `@lit-labs/ssr-client`  |

The adapters create the framework's app themselves (Vue's `createApp`, React's `createRoot`, Preact's `render`, Svelte's `mount`, Solid's `render`, Lit's `render` of the element it defines), so each imports its framework. Keeping them out of `mariner-fe/navigator` means a React app never resolves `vue` and a Vue app never resolves `react`, and the base entry, which every app bundles, stays free of any framework. `vue`, `react`, `react-dom`, `preact`, `svelte`, `solid-js`, `@solidjs/web`, `lit` and `@lit-labs/ssr-client` are optional peer dependencies of `mariner-fe`: an app installs only its own framework. The adapter entries also export the contract's types (`Navigator`, `MountedNavigator`, `NavigatorProps`, `AnyProps`).

#### Vue: `createVueNavigator`

```ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import { pinia } from 'navigator:shared'
import App from './src/App.vue'

export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
```

`createVueNavigator(component, { setup, name })` creates one Vue app per mount (`createApp` with a render function), so every mount has its own component tree and state. `setup` runs on each app before it mounts: install plugins and set app-level config there. A Pinia instance from another app (`navigator:shared`), installed in each app, shares its stores across all of them.

The component gets the props as Vue props. `update` replaces them, and the component re-renders with its state kept:

```vue
<!-- src/App.vue -->
<script setup lang="ts">
defineProps<{ title?: string }>()
</script>

<template>
  <h1>{{ title ?? 'app1' }}</h1>
</template>
```

See the [Vue guide](./vue).

#### React: `createReactNavigator`

```ts
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './src/App'

export const navigator = createReactNavigator(App)
```

`createReactNavigator(component, { root, name })` creates one React root per mount (`createRoot`) and renders `createElement(component, props)` into it; `update` renders it again with the new props, and the component keeps its state. `root` is passed to every `createRoot` (`identifierPrefix`, `onRecoverableError`, …). For `<StrictMode>` or providers, wrap the component in one of your own:

```tsx
// src/main-navigator.tsx
import { StrictMode } from 'react'
import App, { type AppProps } from './App'

export const NavigatorApp = (props: AppProps) => (
  <StrictMode>
    <App {...props} />
  </StrictMode>
)
```

See the [React guide](./react).

#### Preact: `createPreactNavigator`

```tsx
import { createPreactNavigator } from 'mariner-fe/navigator/preact'
import { App } from './src/App'

export const navigator = createPreactNavigator(App)
```

`createPreactNavigator(component, { name })` renders `h(component, props)` into the target per mount (Preact 11's `render`, inside an error boundary); `update` renders it again with the new props, and the component keeps its state. See the [Preact guide](./preact).

#### Svelte: `createSvelteNavigator`

```ts
import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'
import App from './src/App.svelte'

export const navigator = createSvelteNavigator(App)
```

`createSvelteNavigator(component, { name, context })` mounts the component on the target per mount (Svelte 5's `mount`, inside an error boundary; `context` a `Map` of contexts every mount starts with); `update` gives it the new props (as a whole), and the component keeps its state. Part of the adapter is Svelte source your app compiles, so the app's config has `@sveltejs/vite-plugin-svelte`. See the [Svelte guide](./svelte).

#### Solid: `createSolidNavigator`

```ts
import { createSolidNavigator } from 'mariner-fe/navigator/solid'
import App from './src/App'

export const navigator = createSolidNavigator(App)
```

`createSolidNavigator(component, { name })` renders the component into the target per mount (Solid 2's `render`, inside an error boundary); `update` gives it the new props (as a whole: what reads `props.title` follows), and the component keeps its state. The app's config has `@solidjs/vite-plugin`, which compiles its JSX. See the [Solid guide](./solid).

#### Lit: `createLitNavigator`

```ts
// The adapter first: it installs Lit's hydration support, which must come before Lit
import { createLitNavigator } from 'mariner-fe/navigator/lit'
import { App } from './src/App'

export const navigator = createLitNavigator(App)
```

`createLitNavigator(component, { name })` defines the component (a `LitElement` class, never defined by the app) under a tag of Mariner's, `mariner-{name}`, and renders that element into the target per mount; `update` gives it the new props (as a whole: a property left out goes back to the element's default), and the element keeps its state. Its handle's `ready` resolves after the element's first update. No Vite plugin. The element renders into its shadow root, which neither the page's CSS nor the app's CSS files reach: its `static styles` do. See the [Lit guide](./lit).

#### Plain JavaScript and Other Frameworks

For vanilla JavaScript, or any framework without an adapter, write the navigator by hand with `defineNavigator`. `mount` resolves its target with `resolveTarget` (a selector or an element → the element; it throws the same error as the adapters), renders, and returns the instance's `{ update, unmount }`:

```ts
// navigator.ts
import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'

type Props = { title?: string }

export const navigator = defineNavigator<Props>({
  // Each mount is one instance of the app: a page may mount it several times
  mount(target, props = {}) {
    const element = resolveTarget(target)
    const title = document.createElement('h1')
    const render = (next: Props) => {
      title.textContent = next.title ?? 'Hello from vanilla JS'
    }
    element.replaceChildren(title)
    render(props)
    return {
      update: render,
      unmount: () => element.replaceChildren(),
    }
  },
})
```

`defineNavigator` returns the object unchanged and only types it: `defineNavigator<Props>({ … })` types the props, and `defineNavigator({ mount(target, props) { … } })` keeps the object's own type (members beyond `mount` included). This is what `sail create --framework vanilla` writes; with `--ssr` its navigator also has `render` and `hydrate` ([Plain JavaScript apps](./ssr-apps#plain-javascript-apps)).

### Props Types per Framework

A navigator's props are typed by its adapter:

- **React**: the component's props (`function App({ title }: { title?: string })` gives `Navigator<{ title?: string }>`), or explicitly: `createReactNavigator<{ title?: string }>(App)`.
- **Preact**: the component's props, as React's: `createPreactNavigator<{ title?: string }>(App)` to give them explicitly.
- **Solid**: the component's props (`function App(props: { title?: string })`), as React's: `createSolidNavigator<{ title?: string }>(App)` to give them explicitly.
- **Lit**: the element's reactive properties, those its `static properties` declare (not `state: true` ones, nor private or protected ones), typed by its `declare`d fields: `createLitNavigator<{ title?: string }>(App)` to give them explicitly.
- **Svelte**: the component's `$props()` annotation, which [`sail generate`](./type-generation) reads with the app's `svelte/compiler` for other apps; in the app's own code (`declare module '*.svelte'`, Svelte's), give them explicitly: `createSvelteNavigator<{ title?: string }>(App)`.
- **Vue**: the component's props (its `defineProps`, or the `props` option): what TypeScript sees in an app that type-checks `.vue` files with Golar or vue-tsc, and what [`sail generate`](./type-generation#vue-components) reads for other apps. A `declare module '*.vue'` shim says nothing about them, so in an app's own code under a shim, give them explicitly: `createVueNavigator<{ title?: string }>(App)`.
- **Hand-written**: `defineNavigator<Props>({ … })`, or what `mount` annotates.

### Error Phases

`event.detail.phase` says what failed. The handle of a failed mount does nothing when you call it.

| `phase`   | What failed                                                                                                                                                                                                                                           |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mount`   | The first render (or `setup`): the target shows its fallback again                                                                                                                                                                                    |
| `hydrate` | Starting the app on the server's HTML failed: the target shows that HTML again, as it came. With `info: 'mismatch'`, the HTML did not match, the framework rendered over it, and the app runs on ([Server Rendering](#server-rendering-experimental)) |
| `render`  | A later render or lifecycle hook (Vue: also a watcher or an event handler). A Vue app keeps running, as Vue does; a React app is unmounted and the target shows its fallback                                                                          |
| `update`  | The handle's `update` threw                                                                                                                                                                                                                           |
| `unmount` | The handle's `unmount` threw                                                                                                                                                                                                                          |

The detail also has `instance` (the page's first mount of the app is 1, the next 2, …) and `info` (Vue's error info, React's component stack). The framework still logs as it does: a Vue app's own `app.config.errorHandler` (set in `setup`) keeps running, else the adapter logs `[mariner] app1: …`; React logs what its root caught.

React renders after `mount` returns, so its `mariner:error` comes later too, and the handle's [`ready`](#when-the-first-render-is-on-the-page) rejects with it. In an [island](./islands#events-and-errors), both adapters' errors become `mariner-island:error` with the same phase, and `mountIsland` (`mariner-fe/island`) mounts an app from a script without ever throwing.

When the page's `importmap.js` names the [release](./releases) each app runs (a build's does, and `sail serve`'s choice per request), the detail has it too: `release`, so error reports can tell a canary from live.

When the first render throws, or Vue's `setup` does, the adapter unmounts what it started before it puts the fallback back. A React app whose render throws later goes the same way.

### The App's Name

`app` is the app's own name: `sail dev` and `sail build` give it to the adapter the navigator imports, so it is the same in an island, with `navigator.mount()`, inside another app and on the server. The same name is in the [performance measures](#performance-measures) and attributes what the app's components do with [Lighthouse](./lighthouse#ownership)'s and [Helm](./helm#the-app-s-name)'s bindings (`useLighthouse`, `useHelm`); a Lit app's element takes its tag from it. There is nothing to write in the navigator:

```ts
// app1/navigator.ts: its errors, measures and shared state are app1's
export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
```

Set the adapter's `name` option only for another name than the app's: it wins over the build's. A navigator that Mariner does not build (an adapter in another bundler's code) has no name of the build's: it takes the option, else the `name` of the `<mariner-island>` it mounts in, else `navigator` in errors and measures (its bindings' calls are then the page's, unattributed).

### Performance Measures

The adapters measure every mount, update and unmount with `performance.measure()`, and an island measures loading its navigator. The browser's Performance panel shows them under **Timings**, one row per app:

| Name                   | Measures                                                                  |
| ---------------------- | ------------------------------------------------------------------------- |
| `mariner:app1:import`  | An island loading `app1/navigator.js` (`detail`: `{ app, src }`)          |
| `mariner:app1:mount`   | `mount`, until Vue mounted or React committed the first render            |
| `mariner:app1:hydrate` | [`hydrate`](#server-rendering-experimental), as `mount`                   |
| `mariner:app1:update`  | `update`, until the new props are rendered (Vue: the updates of one tick) |
| `mariner:app1:unmount` | `unmount`                                                                 |

The adapters' measures carry `{ app, instance }` as their `detail`, the `id` of the element they mount in when it has one (an island's: the [preview panel](./preview#the-panel) shows each instance's last times by it), and `release` when the page knows it (below). A `PerformanceObserver` sends them wherever the page reports its metrics:

```js
new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    if (!entry.name.startsWith('mariner:')) continue
    const [, app, phase] = entry.name.split(':')
    const { instance, release } = entry.detail ?? {}
    sendMetric({ app, phase, ms: Math.round(entry.duration), instance, release })
  }
}).observe({ type: 'measure', buffered: true })
```

A failed mount is not measured (it is a `mariner:error`), and measuring never throws: where `performance.measure` is missing, nothing is measured.

#### The Release

A build's `importmap.js` notes the [release](./releases) each app runs on the page, as `window.__MARINER__.releases` (`{ app1: '20261206-1408-3f2a9c1d' }`): the live release of the dir, the release `sail serve` chose for the request (a canary, an override), or the one `?mariner=app1@pr-123` picked. The adapters' measures and `mariner:error`, and an island's `import` measure and events, add it as `release`, so monitoring can split numbers by release: a canary against live. Without the script (a page that imports `navigator.js` by URL alone), or in `sail dev`, there is none, and the detail has no `release`.

### Server Rendering (experimental)

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

A server-rendered app is in two halves. On the server, `render(props)` resolves to the app's HTML for those props; the page sends that HTML inside the app's element. In the browser, `hydrate(target, props)` starts the app on that HTML: the framework adopts the nodes it finds instead of rendering them again, so the visitor sees the app before its code has loaded, and nothing flickers when it has.

The adapters have both. `hydrate` is in the browser entries (`mariner-fe/navigator/vue`, `/react`, `/preact`, `/svelte`, `/solid`, `/lit`). `render` is in their server entries, `mariner-fe/navigator/vue/server`, `mariner-fe/navigator/react/server`, `mariner-fe/navigator/preact/server`, `mariner-fe/navigator/svelte/server`, `mariner-fe/navigator/solid/server` and `mariner-fe/navigator/lit/server`: the same `createVueNavigator`, `createReactNavigator`, `createPreactNavigator`, `createSvelteNavigator`, `createSolidNavigator` and `createLitNavigator` with `render` added, which a server build of the app uses in place of the browser entry, so `navigator.ts` stays as it is. The browser entries never import `vue/server-renderer`, `react-dom/server`, `preact-render-to-string`, `svelte/server`, Solid's server build or `@lit-labs/ssr`. A hand-written navigator writes both itself: `render` returns the app's HTML as a string, every value through [`escapeHtml`](../api/navigator#escapehtml), and `hydrate` wires up the nodes it finds ([Plain JavaScript apps](./ssr-apps#plain-javascript-apps)).

```ts
// On the server, the app's server module (ssr: true in its mariner.config; sail build writes it as
// {app}/server-[hash].mjs): `navigator` is app1's createVueNavigator(App, { setup }) with render
const { html } = await navigator.render!({ title: 'Compass' }, { signal: AbortSignal.timeout(2000) })
// The page: <div id="app1">${html}</div>
```

```ts
// In the browser, on that element, with the same props
import { navigator } from 'navigator:app1'

navigator.hydrate!('#app1', { title: 'Compass' })
```

Or let an island do it: [`<mariner-island name="app1" ssr>`](./islands#server-rendered-html-ssr) with the HTML inside hydrates it.

- `render` creates a new app each time (Vue: `createSSRApp` and `setup`; React: the same tree `mount` renders), waits for async `setup`, Suspense and `lazy`, and rejects with the app's first error or on `context.signal`'s abort. React's `useId` matches when both sides have the same `root.identifierPrefix`
- Ids (`useId`) include the instance's id: the target's `id` in the browser, `context.id` on the server (the island's `id`, which a renderer passes), so two islands of an app give other ids ([Ids](../api/navigator#ids))
- `hydrate` returns the handle `mount` returns and measures `mariner:{app}:hydrate`
- HTML that does not match what the app renders for these props: the framework renders over what differs, the app runs on, and the adapter reports a `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'` (Vue only in development builds; React for each error it recovers from)
- An app that throws while hydrating is unmounted, and the element gets the server's HTML back as it was: a page with server rendering shows what the server sent, whatever the app does
- On the server, `mariner-fe/lighthouse` and `mariner-fe/helm` give each app a graph and a route per page view (`installServerRuntimes()`, which the render service calls): [Lighthouse](./ssr-state-and-routes#lighthouse-on-the-server) and [Helm](./ssr-state-and-routes#helm-on-the-server) on the server

See the [Server Rendering](./server-rendering) guide for `ssr: true`, the server module, the CSS file, cargo in a render, the render service, apps with routes and streamed pages, and [Server Rendering](../api/navigator#server-rendering-experimental) in the API.

### Star Re-exports

Using `export * from './src'` works but exposes your entire module surface:

```ts
// navigator.ts
export * from './src'
export const navigator = createVueNavigator(App)
```

While convenient, this makes every export from `src/index.ts` part of your public API. Prefer explicit named exports for a cleaner, more intentional API contract. Star re-exports also reduce tree-shaking effectiveness in shared builds.

::: tip
Keep navigator files lean. Heavy initialization logic should live in your app's components, not at the module top level. Code at the top level of `navigator.ts` runs once, when the module is imported, even if `mount()` is never called; code in the component runs for each instance.
:::

### Navigator File Formats

| File            | Language   | Type generation | Notes                              |
| --------------- | ---------- | --------------- | ---------------------------------- |
| `navigator.ts`  | TypeScript | Yes             | Preferred: full type safety        |
| `navigator.js`  | JavaScript | No              | Works but no cross-app type safety |
| `navigator.tsx` | TypeScript | No              | Not supported: use `.ts` with JSX  |
| `navigator.mts` | TypeScript | No              | Not supported                      |

Only `.ts` and `.js` extensions are recognized by Mariner's project scanner.

### Migrating from 1.x/2.x (contract v1)

Contract v1 navigators took a Vue app or a React root factory, had `unmount()` on the navigator itself and held one instance; React's `mount` took an element id without `#`. In contract v2:

**Vue**: pass the component, and install plugins in `setup`:

```ts
// Before
import { createVueNavigator } from 'mariner-fe/navigator'
import { createApp } from 'vue'

const app = createApp(App)
app.use(pinia)
export const navigator = createVueNavigator(app)

// After
import { createVueNavigator } from 'mariner-fe/navigator/vue'

export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
```

**React**: pass the component, without `createRoot`:

```ts
// Before
import { createReactNavigator } from 'mariner-fe/navigator'
import { createRoot } from 'react-dom/client'

export const navigator = createReactNavigator(createRoot, App)

// After
import { createReactNavigator } from 'mariner-fe/navigator/react'

export const navigator = createReactNavigator(App)
```

**Host pages**: a selector for every app, and the handle `mount` returns to update or unmount it:

```ts
// Before
navigator.mount('app3')
navigator.unmount()

// After
const app3 = navigator.mount('#app3')
app3.update({ title: 'Hi' }) // new
app3.unmount()
```

**Hand-written navigators**: `mount(target, props)` returns `{ update, unmount }` (use `resolveTarget(target)` for the element), and `unmount` moves from the navigator to that handle.

`useCargo` stays in `mariner-fe/navigator`. Run `sail generate` again to get the typed props in `.mariner/mariner.d.ts`.
