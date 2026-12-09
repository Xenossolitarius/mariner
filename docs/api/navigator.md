# Navigator API

The navigator contract (v2), its framework adapters and `useCargo`, in five entries:

| Entry                               | Exports                                                                                                                                                                                                            | Imports                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| `mariner-fe/navigator`              | `Navigator`, `MountedNavigator`, `NavigatorProps`, `AnyProps`, `RenderContext`, `RenderResult`, `NavigatorOptions`, `defineNavigator`, `resolveTarget`, `escapeHtml`, `islandHtml`, `IslandTagOptions`, `useCargo` | nothing                                         |
| `mariner-fe/navigator/vue`          | `createVueNavigator`, `VueNavigatorOptions`, `VueComponentProps`, `MarinerIsland`, `IslandTagOptions`, and the contract's types                                                                                    | `vue`                                           |
| `mariner-fe/navigator/react`        | `createReactNavigator`, `ReactNavigatorOptions`, `MarinerIsland`, `MarinerIslandProps`, `IslandTagOptions`, and the contract's types                                                                               | `react`, `react-dom/client`                     |
| `mariner-fe/navigator/vue/server`   | The same as `/vue`, its navigators with [`render`](#server-rendering-experimental) (experimental)                                                                                                                  | `vue`, `vue/server-renderer`                    |
| `mariner-fe/navigator/react/server` | The same as `/react`, its navigators with [`render`](#server-rendering-experimental) (experimental)                                                                                                                | `react`, `react-dom/client`, `react-dom/server` |

`mariner-fe/navigator` is bundled into every app and imports no framework. Each adapter imports its own, so a React app never resolves `vue` and a Vue app never resolves `react`. `vue` (`^3.3.0`), `react` and `react-dom` (`>=18.0.0`) are optional peer dependencies of `mariner-fe`: install the one your app uses. The `/server` entries are for a server build of an app; only they import a server renderer, so what a browser loads never does.

The `<mariner-island>` element is in [`mariner-fe/island`](#mariner-fe-island). The guides: [Navigators](../guide/navigators), [Islands](../guide/islands).

## Types

### Navigator

What a microfrontend exports as `navigator`.

```ts
type Navigator<Props extends object = AnyProps> = {
  mount(target: string | Element, props?: Props): MountedNavigator<Props>
  // Server rendering (experimental)
  render?(props?: Props, context?: RenderContext): Promise<RenderResult>
  hydrate?(target: string | Element, props?: Props): MountedNavigator<Props>
}
```

`mount` renders one instance of the app into `target` with `props` and returns its handle. `target` is a CSS selector or an element; a string is always a selector (`'#app1'`, never a bare id). Mounting again renders another instance, with its own state.

`render` and `hydrate` are optional: `render` gives the app's HTML for some props on a server, `hydrate` starts the app in the browser on that HTML instead of rendering it again. See [Server Rendering](#server-rendering-experimental).

### MountedNavigator

One mount of a navigator: what `mount()` returns.

```ts
type MountedNavigator<Props extends object = AnyProps> = {
  update(props: Props): void
  unmount(): void
  ready?: Promise<void>
}
```

| Member          | Behavior                                                                                                                                                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `update(props)` | Gives the instance new props. They replace the current ones as a whole (a key left out is gone); the app keeps its state, it is never mounted again                                                                                       |
| `unmount()`     | Removes the instance from its element and releases it. Calling it again does nothing; `update` after it does nothing                                                                                                                      |
| `ready`         | Optional. For a navigator whose first render is on the page only after `mount()` returned (React): resolves once it is (or once unmounted first), rejects with the error when it failed. `<mariner-island>` and `mountIsland` wait for it |

A navigator that renders within `mount()` (Vue, most hand-written ones) leaves `ready` out. See [When the First Render Is on the Page](../guide/navigators#when-the-first-render-is-on-the-page).

### AnyProps

The props of a navigator that does not say which it takes: any object. The default of every `Props` parameter.

```ts
type AnyProps = Record<string, unknown>
```

### NavigatorProps

The props a navigator mounts with.

```ts
type NavigatorProps<N> = N extends Navigator<infer Props> ? Props : never
```

```ts
import type { NavigatorProps } from 'mariner-fe/navigator'
import { navigator } from 'navigator:app1'

type App1Props = NavigatorProps<typeof navigator> // { readonly title?: string }
```

### RenderContext and RenderResult

What [`render`](#server-rendering-experimental) takes besides the props, and what it resolves to (experimental).

```ts
type RenderContext = {
  request?: Request // the request the page is rendered for
  signal?: AbortSignal // abort the render: it rejects
  id?: string // the id of the element the HTML goes into (the island's): the app's ids include it
}

type RenderResult = {
  html: string // the app's HTML, for the element hydrate starts on
  head?: string // markup for the page's <head> (the adapters give none yet)
}
```

## createVueNavigator

A navigator rendering a Vue component. From `mariner-fe/navigator/vue`.

```ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import { pinia } from 'navigator:shared'
import App from './src/App.vue'

// The props are App.vue's: defineProps<{ title?: string }>()
export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
```

### Signature

```ts
function createVueNavigator<Props extends object = never, C extends Component = Component>(
  component: C,
  options?: VueNavigatorOptions,
): Navigator<[Props] extends [never] ? VueComponentProps<C> : Props>

type VueNavigatorOptions = {
  setup?: (app: App<Element>) => void
  name?: string
}
```

| Option  | Description                                                                                                                                                                                                                                                                         |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup` | Runs on each Vue app the navigator creates (one per mount), before it mounts: install plugins and set app-level config (`(app) => app.use(pinia)`)                                                                                                                                  |
| `name`  | The app's name in [`mariner:error`](#mariner-error), the [performance measures](#performance-measures) and [Lighthouse](../guide/lighthouse#ownership)'s bindings (`useLighthouse` in its components). Default: the `name` of the `<mariner-island>` it mounts in, else `navigator` |

### Behavior

- Each `mount` creates its own Vue app: `createApp` with a render function that renders `component` with a `shallowReactive` props object, then `setup(app)`, then `app.mount(element)`
- `update(props)` replaces that object's keys (a key the new props lack is deleted), so the component re-renders with its state kept
- `unmount()` calls `app.unmount()`
- Props the component does not declare fall through as attributes, as with any Vue component
- An error goes to `app.config.errorHandler` (the one `setup` set, else `console.error`) and to a [`mariner:error`](#mariner-error) event on the target. When the first render or `setup` throws, the app is unmounted, the target gets back what it held before `mount` (phase `mount`), and the handle's `update` and `unmount` do nothing. A later error (a render, a lifecycle hook, a watcher, an event handler) is phase `render`: the app keeps running, as Vue's own handler lets it
- It measures `mariner:{name}:mount`, `:update` (until Vue rendered the new props) and `:unmount`
- `hydrate(target, props)` (experimental) is the same with `createSSRApp`: it adopts the HTML [`render`](#server-rendering-experimental) gave for these props instead of rendering it, and measures `mariner:{name}:hydrate`

### Props

Inferred from the component when TypeScript sees its type: a component made with `defineComponent`, a functional component, or a `.vue` file type-checked with Golar or vue-tsc (`VueComponentProps<C>`; Vue's own `key`, `ref`, `class`, `style` are left out). [Type generation](../guide/type-generation#vue-components) reads a `.vue` file's props as well (Vue's own declaration emit, else `@vue/compiler-sfc`), so other apps and islands see them with no generic. A `.vue` file typed by a `declare module '*.vue'` shim says nothing to the app's own code, and takes `AnyProps` there: give its props explicitly, `createVueNavigator<{ title?: string }>(App)`.

## createReactNavigator

A navigator rendering a React component. From `mariner-fe/navigator/react`.

```ts
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './src/App'

export const navigator = createReactNavigator(App)
```

### Signature

```ts
function createReactNavigator<Props extends object = Record<string, never>>(
  component: JSXElementConstructor<Props>,
  options?: ReactNavigatorOptions,
): Navigator<Props>

type ReactNavigatorOptions = {
  root?: RootOptions
  name?: string
}
```

| Option | Description                                                                                                                                                                                                                                                                         |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `root` | Options of every root the navigator creates (`createRoot(element, root)`, `hydrateRoot`'s too: `identifierPrefix`, `onRecoverableError`, …). Each instance adds its [id](#ids) to `identifierPrefix`; the server entry's `render` uses it too                                       |
| `name` | The app's name in [`mariner:error`](#mariner-error), the [performance measures](#performance-measures) and [Lighthouse](../guide/lighthouse#ownership)'s bindings (`useLighthouse` in its components). Default: the `name` of the `<mariner-island>` it mounts in, else `navigator` |

### Behavior

- Each `mount` creates its own root (`createRoot`) and renders `createElement(component, props)` into it, inside an error boundary of its own
- `update(props)` renders it again with the new props; the component keeps its state
- `unmount()` calls `root.unmount()`
- A render or lifecycle error (React logs it as usual) unmounts the root, gives the target back what it held before `mount`, and dispatches [`mariner:error`](#mariner-error): phase `mount` before the first commit, `render` after it. React renders after `mount` returns, so the event comes after it too
- The handle's `ready` resolves at the first commit and rejects with the error when the first render fails, so an island dispatches `mariner-island:mount` only once the app is on the page. Errors of event handlers and effects' async work are not render errors: React does not catch them, and neither does the adapter
- It measures `mariner:{name}:mount` and `:update` until React committed, and `:unmount`
- `hydrate(target, props)` (experimental) is the same with `hydrateRoot`: it adopts the HTML [`render`](#server-rendering-experimental) gave for these props, and `ready` and the measure (`mariner:{name}:hydrate`) are at its first commit

### Props

The component's props (`function App({ title }: { title?: string })` gives `Navigator<{ title?: string }>`), or given explicitly: `createReactNavigator<{ title?: string }>(App)`. For `<StrictMode>` or providers, wrap the component in one of your own:

```tsx
const NavigatorApp = (props: AppProps) => (
  <StrictMode>
    <App {...props} />
  </StrictMode>
)

export const navigator = createReactNavigator(NavigatorApp)
```

## MarinerIsland

A `<mariner-island>` rendered by a Vue or React app: another app inside this one, which the island runtime on the page mounts ([Islands Inside an App](../guide/islands#islands-inside-an-app)). From `mariner-fe/navigator/vue` and `mariner-fe/navigator/react`; their `/server` entries export the same component.

```vue
<MarinerIsland name="cart" :props="{ currency }" fallback="Loading the cart…" />
```

```tsx
<MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />
```

### Signature

Vue's is a component (`defineComponent`) with the props `IslandTagOptions<Name>`, generic in `Name`. React's:

```ts
function MarinerIsland<Name extends string = string>(props: MarinerIslandProps<Name>): ReactElement
type MarinerIslandProps<Name extends string = string> = IslandTagOptions<Name> & { className?: string }

type IslandTagOptions<Name extends string = string> = {
  name?: Name
  src?: string
  props?: Name extends keyof MarinerIslands ? MarinerIslands[Name] : AnyProps
  loading?: 'eager' | 'visible' | 'idle'
  timeout?: number
  id?: string
  fallback?: string
}
```

`name` types `props` from the generated `MarinerIslands` map, in JSX and in a template a type checker reads (Golar, vue-tsc); a name the map lacks takes any object.

### Behavior

- It renders `<mariner-island>` with the attributes `id`, `name`, `src`, `loading`, `timeout` and `props` (`JSON.stringify(props)`), each when given; never `ssr`
- The app owns the element and its attributes, the island runtime its children: the framework never renders them again. Vue renders the `fallback` as a text child when it mounts the component and on the server (read once, in `setup`), and none when it hydrates, so it leaves the island's children as they are. React sets the escaped `fallback` as `dangerouslySetInnerHTML`, the same object on every render, with `suppressHydrationWarning`
- New `props`: Vue writes the `props` attribute (the `^props` binding); React 19 sets the element's `props` property to the JSON, which the island takes as it takes the attribute; React 18 writes the attribute. The island calls the app's `update`
- Vue's `class` and `style` fall through to the element; React takes `className`
- On the server it renders the element with its fallback: the app inside is client-only
- An app that never renders it leaves it out of its bundle (its definition is pure)

## Server Rendering (experimental)

::: warning Experimental
Server rendering is experimental: `render` and `hydrate` may change in a minor release.
:::

A navigator may have two more members: `render(props, context)`, run on a server, resolves to the app's HTML for those props; `hydrate(target, props)`, run in the browser on an element holding that HTML, starts the app on it instead of rendering it again, and returns the same handle as `mount`. Both are optional: a navigator without them mounts as before. The adapters have both; a hand-written navigator writes its own, its HTML a string built with [`escapeHtml`](#escapehtml) ([Plain JavaScript apps](../guide/server-rendering#plain-javascript-apps)).

### The Server Entries

`mariner-fe/navigator/vue/server` and `mariner-fe/navigator/react/server` are drop-in replacements for the browser entries: the same `createVueNavigator` and `createReactNavigator`, the same options and types, with `render` added. A server build of the app resolves `mariner-fe/navigator/vue` (or `/react`) to its `/server` entry, so `navigator.ts` stays as it is. Mariner's server build will do that; until it does, alias the entry in a server bundle of your own (Vite's `resolve.alias` in an SSR build):

```ts
// What a server build makes of app1/navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue/server'
import { createPinia } from 'pinia'
import App from './src/App.vue'

export const navigator = createVueNavigator(App, { setup: (app) => app.use(createPinia()) })

// In the server
const { html } = await navigator.render!({ title: 'Compass' }, { signal: AbortSignal.timeout(2000) })
// '<article><h2>Compass</h2>…</article>'
```

The browser entries have `hydrate` but never import `vue/server-renderer` or `react-dom/server`.

### render

|                  | `createVueNavigator` (`/vue/server`)                                                            | `createReactNavigator` (`/react/server`)                  |
| ---------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Renders          | A new app per call (`createSSRApp`), `setup` run on it, then `renderToString`                   | `renderToReadableStream`, read once `allReady`            |
| Waits for        | Async `setup` (Suspense), a router on Helm's history at the page view's location (`isReady()`)  | Suspense and `lazy`                                       |
| Rejects with     | The app's first error, even one Vue would only log (the app's own `errorHandler` still gets it) | The app's first error, one inside a Suspense boundary too |
| `context.signal` | Rejects as it aborts (Vue cannot stop a render: it runs on, its HTML dropped)                   | Aborts the render: rejects                                |
| Ids              | `useId` with `app.config.idPrefix` and `context.id` ([Ids](#ids))                               | `useId` with `root.identifierPrefix` and `context.id`     |

Each call renders a new app, so a plugin or store made in `setup` belongs to that request; other state a module keeps is shared by every request the process renders. A router and a pinia the module keeps are the exception in a server build: its `createRouter` and `createPinia` make one per page view (`pageViewRouter`, `pageViewPinia`, exported by `/vue/server` for the build's modules; [vue-router and Pinia on the server](../guide/server-rendering#vue-router-and-pinia-on-the-server)). A router whose guard redirected renders nothing (`html: ''`): the island's redirect. `render` names the app as `mount` does (`name`, for Lighthouse's bindings). With `installServerRuntimes()` (the renderers call it), `mariner-fe/lighthouse` and `mariner-fe/helm` are each page view's own ([Lighthouse on the server](../guide/server-rendering#lighthouse-on-the-server)). `context.request` is passed through; the adapters do not read it.

### hydrate

Call it on the element holding `render`'s HTML, with the same props:

```ts
import { navigator } from 'navigator:app1'

const app1 = navigator.hydrate!('#app1', { title: 'Compass' })
```

- It adopts the server's nodes (nothing is rendered again) and returns the handle `mount` returns: `update`, `unmount`, and for React `ready`
- Vue, after `setup`: the app's pinia (`app.use(pinia)`) gets the stores of the page's `<script type="application/json" data-mariner="pinia" data-app="{name}">` it does not hold yet, and an app with a router (`app.use(router)`) hydrates once `router.isReady()`, so it finds the route the server rendered: its handle has `ready` then (rejecting when hydrating failed), the measure comes after it, and an `unmount` meanwhile means it never mounts
- It measures `mariner:{name}:hydrate` in place of `:mount`
- A mismatch (the HTML is not what the app renders for these props): the framework renders over what differs, and the adapter dispatches [`mariner:error`](#mariner-error) with `phase: 'hydrate'` and `info: 'mismatch'`. The app runs on. Vue reports a mismatch in development builds only (its production build logs one line, which the adapter cannot see); the warning still goes to the app's `warnHandler`, else the console. React's is each recoverable error of the root, still passed to `root.onRecoverableError`, else to React's default report
- A failure (the first render throws): the app is unmounted, the element gets the server's HTML back exactly as it was (the adapter keeps a copy before hydrating), `mariner:error` says `phase: 'hydrate'`, `ready` rejects (React's, a routed Vue app's), and the handle does nothing
- React: give the same `root.identifierPrefix` to the server entry and the browser one, so `useId` matches

### Ids

Two instances of an app on one page must not give the same ids (`useId`: a label's `for`, `aria-*`), and hydrating must find the ids the server gave. Each instance adds an id to the framework's prefix:

- In the browser (`mount`, `hydrate`): the target's `id`. For an island, its `id` attribute: `<mariner-island id="log-2" name="logbook">`
- On the server (`render`): `context.id`, the `id` of the island the HTML goes into. A renderer gives it whenever the island has one; without it, hydrating that island finds other ids (a mismatch: Vue reports it in development, React logs it in development and keeps the server's attributes)
- React's ids get `{root.identifierPrefix}{id}-` (`_log-2-R_0_`), Vue's `{app.config.idPrefix or v}-{id}` (`v-log-2-0`; a prefix `setup` set comes first)
- No id (a target without one, no `context.id`): the framework's own prefix, as before. Two islands of an app that uses `useId` should have ids

`sail dev`'s preview pages give each island an id and pass it to `render`.

A [`<mariner-island ssr>`](../guide/islands#server-rendered-html-ssr) calls `hydrate` for you.

### The Rest

The server build of the apps, the render service, cargo in a render, Lighthouse and Helm per page view and streamed pages: [Server Rendering](../guide/server-rendering). React's `render` reads React's stream whole (Suspense resolved): its HTML is not streamed into the island.

## defineNavigator

Types a hand-written navigator and returns it unchanged (no runtime cost). For plain JavaScript and frameworks without an adapter.

```ts
function defineNavigator<T extends NavigatorOptions>(navigator: T): T
function defineNavigator<Props extends object>(navigator: NavigatorOptions<Props>): Navigator<Props>

type NavigatorOptions<Props extends object = AnyProps> = Navigator<Props>
```

- `defineNavigator({ mount(target, props) { … } })` keeps the object's own type: members beyond `mount` included, props as `mount` annotates them (else `AnyProps`)
- `defineNavigator<Props>({ … })` types `props` as `Props`

`mount` must return the instance's `{ update, unmount }`:

```ts
import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'

export const navigator = defineNavigator<{ title?: string }>({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    const render = (next: { title?: string }) => {
      element.textContent = next.title ?? 'Hello'
    }
    render(props)
    return {
      update: render,
      unmount: () => element.replaceChildren(),
    }
  },
})
```

## resolveTarget

The element a navigator mounts into: `target` itself, or the first element the CSS selector matches. The adapters use it; hand-written navigators should too, so every navigator takes the same targets and fails the same way.

```ts
function resolveTarget(target: string | Element): Element
```

```ts
resolveTarget('#app1') // document.querySelector('#app1')
resolveTarget('.sidebar [data-app]') // the first match
resolveTarget(element) // element
resolveTarget('#missing') // throws: mariner: no element matches the mount target "#missing"
```

## escapeHtml

Text for HTML: the value with `&`, `<`, `>`, `"` and `'` replaced by `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&#39;`. For a hand-written navigator's `render`, whose HTML is a string ([Plain JavaScript apps](../guide/server-rendering#plain-javascript-apps)), and for any HTML an app writes as text. From `mariner-fe/navigator`; it imports nothing and touches no DOM, so it runs on a server.

```ts
function escapeHtml(value: unknown): string
```

```ts
import { escapeHtml } from 'mariner-fe/navigator'

escapeHtml('Fish & <Chips>') // 'Fish &amp; &lt;Chips&gt;'
escapeHtml(`"Créac'h"`) // '&quot;Créac&#39;h&quot;'
escapeHtml(42) // '42'
escapeHtml(null) // ''

const html = `<h2 title="${escapeHtml(props.title)}">${escapeHtml(props.title)}</h2>`
```

- Any value is `String(value)` first (a number, a boolean, an object's `toString()`); `null` and `undefined` give `''`
- Safe in an element's content and in a quoted attribute value (`"…"` or `'…'`). Not in an unquoted attribute, inside `<script>` or `<style>`, as a tag or attribute name or in an event handler attribute; and it leaves a URL a URL (`javascript:` included): check a link's scheme yourself
- It escapes again what is already escaped (`&amp;` → `&amp;amp;`): escape each value once, where it goes into the HTML
- The one helper Mariner gives for HTML: no template tag, no virtual DOM

## islandHtml

A `<mariner-island>` as an HTML string: for a hand-written navigator that renders an island of another app ([Islands Inside an App](../guide/islands#plain-javascript-islandhtml)), in its `render` and in its `mount` through `innerHTML`. From `mariner-fe/navigator`; it imports nothing and touches no DOM.

```ts
function islandHtml<Name extends string = string>(options: IslandTagOptions<Name>): string
```

```ts
import { islandHtml } from 'mariner-fe/navigator'

islandHtml({ name: 'cart', props: { currency: 'EUR' }, fallback: 'Loading <cart>' })
// '<mariner-island name="cart" props="{&quot;currency&quot;:&quot;EUR&quot;}">Loading &lt;cart&gt;</mariner-island>'
```

- The attributes [`MarinerIsland`](#marinerisland) renders, in its order, each value through [`escapeHtml`](#escapehtml); the `fallback` as escaped text
- Give the island new props through its `props` property (`island.props = { currency: 'USD' }`) or attribute: never write into its children

## useCargo

Returns server-side data from the app's `cargo.ts` file. From `mariner-fe/navigator`.

```ts
import { useCargo } from 'mariner-fe/navigator'

const data = useCargo<{ greeting: string; features: { darkMode: boolean } }>()
```

### Signature

```ts
function useCargo<T = any>(): T
```

### How it works

`useCargo()` is a compile-time function. It throws at runtime if not transformed by the cargo plugin. The `resolveCargo` Vite plugin replaces `useCargo()` calls with data from the `virtual:mariner-cargo` virtual module.

| Where                | Replacement                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Dev                  | `import __mariner_cargo__ from "virtual:mariner-cargo?root=..."` — the cargo runs on every page load                     |
| Build, `build` cargo | Same virtual module import — the data, run once at build time, is in the code                                            |
| Build, `runtime`     | The virtual module re-exports `/{rootBase}/{app}/cargo-data.js` — answered by `sail serve` per request                   |
| Build, `inline`      | The virtual module exports `__MARINER_CARGO__`, the first line of `navigator.js` — filled in by `sail serve` per request |

See [Cargo Modes](../guide/cargo#cargo-modes).

### Usage in Vue components

Works inside `<script setup>` — the plugin runs after the Vue compiler:

```vue
<script setup lang="ts">
import { useCargo } from 'mariner-fe/navigator'

const data = useCargo<{ greeting: string }>()
</script>

<template>
  <div>{{ data?.greeting }}</div>
</template>
```

::: tip
`useCargo()` is a singleton per app. Every call returns the same data — the cargo function runs once per page load (dev, `runtime`, `inline`) or once per build (`build`). It is module-level: every instance of the app on a page (every mount, every island) sees the same data.
:::

## mariner:error

The adapters never take the page down with them: they catch the app's errors, put back the target's content when the app cannot show, and dispatch a `mariner:error` event on the target. It bubbles, so a listener on `document` sees every app's:

```ts
document.addEventListener('mariner:error', (event) => {
  const { app, instance, phase, error, info } = event.detail
  reportToMonitoring({ app, instance, phase, error, info })
})
```

```ts
type NavigatorErrorDetail = MountErrorDetail | LighthouseErrorDetail | HelmErrorDetail

type MountErrorDetail = {
  app: string // the adapter's `name`, else the island's `name`, else 'navigator'
  instance: number // which mount of the app on this page: 1, 2, …
  phase: MountErrorPhase
  error: unknown
  info?: string // Vue's error info, React's component stack; 'mismatch' (phase hydrate)
  release?: string // the release the app runs, when the page's import map knows it
}

type MountErrorPhase = 'mount' | 'hydrate' | 'render' | 'update' | 'unmount'
type NavigatorErrorPhase = MountErrorPhase | 'lighthouse' | 'helm'
```

[Lighthouse](./lighthouse#errors) dispatches the same event on `document` for its own errors, with `phase: 'lighthouse'` and a detail of its own (`LighthouseErrorDetail`: `{ app, phase, error, info, key?, action?, event?, release? }`, `app` `null` for the page), and so does [Helm](./helm#errors), the page router, with `phase: 'helm'` (`HelmErrorDetail`: `{ app, phase, error, info, route?, url?, release? }`). Check `phase` before reading `instance`:

```ts
document.addEventListener('mariner:error', ({ detail }) => {
  if (detail.phase === 'lighthouse') report(detail.app, detail.info, detail.key, detail.error)
  else if (detail.phase === 'helm') report(detail.app, detail.info, detail.url, detail.error)
  else report(detail.app, detail.phase, detail.instance, detail.error)
})
```

| `phase`   | What failed                                                                                                                                                                                                                |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mount`   | The first render (or Vue's `setup`): the app is gone, the target shows what it held before `mount`                                                                                                                         |
| `hydrate` | [Hydrating](#hydrate) the server's HTML (experimental) failed: the app is gone, the target shows that HTML as it came. With `info: 'mismatch'`, the HTML did not match: the framework rendered over it and the app runs on |
| `render`  | A later render or lifecycle hook (Vue: a watcher, an event handler too). A Vue app keeps running; a React app is gone, the target shows what it held                                                                       |
| `update`  | The handle's `update` threw                                                                                                                                                                                                |
| `unmount` | The handle's `unmount` threw                                                                                                                                                                                               |

`mount` throws only when the target matches nothing. The types come from `mariner-fe/navigator` (and both adapter entries); the event is in `GlobalEventHandlersEventMap`. An island passes it on as `mariner-island:error` with the same phase. A hand-written navigator can dispatch the same event for its own errors.

## Performance Measures

The adapters and the island runtime measure what they do with `performance.measure()`, so the browser's Performance panel shows each app under Timings, and a `PerformanceObserver` can send them to monitoring:

| Name                    | From               | Measures                                                         | `detail`                           |
| ----------------------- | ------------------ | ---------------------------------------------------------------- | ---------------------------------- |
| `mariner:{app}:import`  | `<mariner-island>` | Loading the navigator module                                     | `{ app, src, id?, release? }`      |
| `mariner:{app}:mount`   | The adapters       | `mount`: until Vue mounted, until React committed the first time | `{ app, instance, id?, release? }` |
| `mariner:{app}:hydrate` | The adapters       | [`hydrate`](#hydrate) (experimental), as `mount`                 | `{ app, instance, id?, release? }` |
| `mariner:{app}:update`  | The adapters       | `update` until the new props are rendered (Vue: one per tick)    | `{ app, instance, id?, release? }` |
| `mariner:{app}:unmount` | The adapters       | `unmount`                                                        | `{ app, instance, id?, release? }` |

`app` is the adapter's `name` option, else the island's `name`, else `navigator`. `id` is the `id` of the element the app mounts in (an island's), when it has one: the [preview panel](../guide/preview#the-panel) shows each instance's last times by it. `release` is there when the page knows it ([`window.__MARINER__`](#the-release-on-the-page)). A failed mount is not measured (it is a `mariner:error`). Measuring never throws: without `performance.measure` it does nothing. See [Performance Measures](../guide/navigators#performance-measures).

## The Release on the Page

```ts
type MarinerPage = {
  releases?: Record<string, string>
  cargo?: Record<string, 'build' | 'runtime' | 'inline' | 'page'>
  island?: { url: string; integrity?: string; version: string } // MarinerIslandRuntime
  nonce?: string // set by the page
  lighthouse?: {
    record?: boolean // record Lighthouse's log from the page's start (sail dev's importmap.js sets it)
    initial?: Record<string, unknown> // each beacon's literal initial value, by key (every importmap.js)
    actions?: Record<string, string[]> // each beacon's action names, by key (every importmap.js)
  }
  helm?: {
    base?: string // the page base of the apps' routes, set by the page
    routes?: Record<string, Record<string, string>> // each app's named routes: app → name → pattern (importmap.js)
  }
} // window.__MARINER__
```

`importmap.js` (a build's, either kind, and `sail serve`'s) notes the release each app runs as `window.__MARINER__.releases` (`{ app1: '20261206-1408-3f2a9c1d' }`): a build's live releases, the ones `sail serve` chose for the request (a canary's side, an override), or a `?mariner=` override. The adapters and `<mariner-island>` read it into `mariner:error`, the island events and the measures, so monitoring can split numbers by release. Without it (no `importmap.js`, `sail dev`) they carry no `release`. A build's `importmap.js` also notes each app's [cargo mode](../guide/cargo#cargo-modes) as `window.__MARINER__.cargo` (the apps with a `cargo.ts`): `<mariner-island>` preloads a `runtime` app's `cargo-data.js` with its `navigator.js`. Every `importmap.js` notes the [island runtime](../guide/islands#the-stable-name-or-the-hashed-one) its dir serves as `island` (a build's content-hashed copy with its integrity; `sail dev`'s readable one). `nonce` is the page's to set, for a page without `<meta property="csp-nonce">` ([CSP](../guide/csp#where-mariner-finds-the-nonce)). `lighthouse.record` makes [Lighthouse](../guide/lighthouse#the-overlay) log writes and events from the page's start, for the overlay (`sail dev`'s `importmap.js` sets it); every `importmap.js` notes the beacons the apps define as `lighthouse.initial` (each literal `initial`) and `lighthouse.actions` (each beacon's action names), so a beacon read before its app has loaded has its value and its actions ([Before the Definition](../guide/lighthouse#before-the-definition)). `helm.base` is the [page base](../guide/helm#the-page-base) of the apps' routes, the page's to set before the first app uses Helm; every `importmap.js` notes the apps' named routes as `helm.routes`, so [`href`](./helm#href) knows the routes of apps that are not on the page. `MarinerPage` comes from `mariner-fe/navigator`. See [The Release](../guide/navigators#the-release).

## Errors

| Message                                                                              | When                                                                             |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `mariner: no element matches the mount target "<selector>"`                          | `mount` (any adapter, or `resolveTarget`) got a selector that matches no element |
| `useCargo() was not transformed by the Mariner cargo plugin. Is the plugin enabled?` | `useCargo()` ran untransformed: the module was not built or served by Mariner    |

## mariner-fe/island

Importing `mariner-fe/island` defines the [`<mariner-island>`](../guide/islands) element (unless it is defined already). It is the same module `sail dev` and `sail build` serve as `mariner-island.js`, for apps that bundle it.

| Export                       | Description                                                                                                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MarinerIslandElement<Name>` | The element's class. `props` is typed from the generated `MarinerIslands` map for `Name` (`AnyProps` for a name it lacks); setting it takes an object, or a string read as the `props` attribute's JSON |
| `ISLAND_TAG`                 | `'mariner-island'`                                                                                                                                                                                      |
| `islandBase()`               | The URL `name` resolves against: `{base}/{name}/navigator.js`. By default the directory of the module's own URL                                                                                         |
| `setIslandBase(url)`         | Sets that URL (`'https://cdn.example.com/mfe/'`), for islands that start loading after the call: needed when a bundler serves the module                                                                |
| `IslandProps<Name>`          | The props of the app named `Name`, from `MarinerIslands`                                                                                                                                                |
| `IslandLoading`              | `'eager' \| 'visible' \| 'idle'`                                                                                                                                                                        |
| `IslandEventDetail`          | `mariner-island:mount`'s detail: `{ name, src, release?, hydrated? }` (`hydrated: true`: the app started on the server's HTML, experimental)                                                            |
| `IslandErrorDetail`          | `mariner-island:error`'s detail: `{ name, src, release?, phase, error, info? }` (`info`: the adapter's, such as `'mismatch'`)                                                                           |
| `IslandErrorPhase`           | `'props' \| 'src' \| 'import' \| 'navigator' \| 'mount' \| 'hydrate' \| 'render' \| 'update' \| 'unmount'`                                                                                              |
| `mountIsland(target, opts)`  | Mounts an app in a `<mariner-island>` put into `target`, never throws: `{ element, ready, update, unmount }`. See [From JavaScript](../guide/islands#from-javascript-mountisland)                       |
| `MountIslandOptions<Name>`   | `mountIsland`'s options: `name`, `src`, `props`, `fallback` (text or a node), `loading`, `timeout` (ms), `ssr` (the target holds the app's server HTML: hydrate it, experimental)                       |
| `MountIslandResult`          | What `ready` settles with: `{ mounted: true }` or `{ mounted: false, phase, error }` (`phase` is an `IslandErrorPhase` or `'target'`)                                                                   |
| `MountedIsland<Name>`        | What `mountIsland` returns                                                                                                                                                                              |
| `NavigatorErrorDetail`       | `mariner:error`'s detail (see [Errors](#errors)), re-exported with `NavigatorErrorPhase`                                                                                                                |

It also declares the global `MarinerIslands` interface (filled by `sail generate`), `'mariner-island'` in `HTMLElementTagNameMap`, and both events in `GlobalEventHandlersEventMap`. See [Islands](../guide/islands).

## Migrating from 1.x/2.x (contract v1)

| Contract v1                                                                        | Contract v2                                                                                   |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `createVueNavigator(app)` from `mariner-fe/navigator`, `app` from `createApp(App)` | `createVueNavigator(App, { setup: (app) => app.use(pinia) })` from `mariner-fe/navigator/vue` |
| `createReactNavigator(createRoot, App)` from `mariner-fe/navigator`                | `createReactNavigator(App)` from `mariner-fe/navigator/react`                                 |
| `navigator.mount('app3')` (React: an id), `navigator.mount('#app1')` (Vue)         | `navigator.mount('#app3')`: a selector (or an element) for every navigator                    |
| `navigator.unmount()`                                                              | `const app = navigator.mount('#app3')`, then `app.unmount()`                                  |
| —                                                                                  | `app.update({ title: 'Hi' })`                                                                 |
| One instance per navigator                                                         | One instance per mount                                                                        |
| Hand-written: `{ mount(id), unmount() }`                                           | `defineNavigator({ mount(target, props) { …; return { update, unmount } } })`                 |

`useCargo` stays in `mariner-fe/navigator`. The [Navigators guide](../guide/navigators#migrating-from-1-x-2-x-contract-v1) shows the code before and after.
