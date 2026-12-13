# Navigator API

A **navigator** is how a page starts your app: an object with a `mount` function, exported from the app's `navigator.ts`. You make it with one function, from the entry of your framework:

```ts
// navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

export const navigator = createVueNavigator(App)
```

This page lists what those entries export. The guides explain how to use it: [Navigators](../guide/navigators), [Islands](../guide/islands) and one per framework.

## The Exports

**From your framework's entry** (`mariner-fe/navigator/vue`, `/react`, `/preact`, `/svelte`, `/solid`, `/lit`):

| Export                                                                                                                                                                                                                                                                                           | What it does                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| [`createVueNavigator`](#createvuenavigator), [`createReactNavigator`](#createreactnavigator), [`createPreactNavigator`](#createpreactnavigator), [`createSvelteNavigator`](#createsveltenavigator), [`createSolidNavigator`](#createsolidnavigator), [`createLitNavigator`](#createlitnavigator) | Makes a navigator from a component |
| [`MarinerIsland`](#marinerisland)                                                                                                                                                                                                                                                                | Shows another app inside this one  |

**From `mariner-fe/navigator`**, for any app:

| Export                                                         | What it does                                    |
| -------------------------------------------------------------- | ----------------------------------------------- |
| [`useCargo`](#usecargo)                                        | Gives the data of the app's `cargo.ts`          |
| [`defineNavigator`](#definenavigator)                          | Types a navigator you write by hand             |
| [`resolveTarget`](#resolvetarget)                              | Finds the element such a navigator mounts into  |
| [`escapeHtml`](#escapehtml)                                    | Makes a value safe to write into HTML           |
| [`islandHtml`](#islandhtml)                                    | Writes another app's island as an HTML string   |
| [`Navigator`, `MountedNavigator`, `NavigatorProps`, …](#types) | The types. Every framework's entry has them too |

**From [`mariner-fe/island`](#mariner-fe-island)**: the `<mariner-island>` element and `mountIsland`, for a page that bundles them.

`mariner-fe/navigator` is bundled into every app and imports no framework. Each adapter imports its own, so a React app never resolves `vue` and a Vue app never resolves `react`.

## The Adapters

| Adapter                 | From                          | Needs                                                                               |
| ----------------------- | ----------------------------- | ----------------------------------------------------------------------------------- |
| `createVueNavigator`    | `mariner-fe/navigator/vue`    | `vue` `^3.3.0`                                                                      |
| `createReactNavigator`  | `mariner-fe/navigator/react`  | `react`, `react-dom` `>=18.0.0`                                                     |
| `createPreactNavigator` | `mariner-fe/navigator/preact` | `preact` `^11.0.0`                                                                  |
| `createSvelteNavigator` | `mariner-fe/navigator/svelte` | `svelte` `^5.20.0`, and `@sveltejs/vite-plugin-svelte` in the app's config          |
| `createSolidNavigator`  | `mariner-fe/navigator/solid`  | `solid-js`, `@solidjs/web` `^2.0.0`, and `@solidjs/vite-plugin` in the app's config |
| `createLitNavigator`    | `mariner-fe/navigator/lit`    | `lit` `^3.0.0`, `@lit-labs/ssr-client` `^1.1.0`. No Vite plugin                     |

These are optional peer dependencies of `mariner-fe`: install the one your app uses. Each entry also exports `MarinerIsland`, its options' type and the contract's types. Each has a [`/server` twin](#the-server-entries), for a server build of the app.

### What They All Do

- **`mount`** starts a new instance of the app, with its own state. Mounting again starts another.
- **`update(props)`** gives the component the new props as a whole: a key left out is gone. The component keeps its state.
- **`unmount()`** takes the instance off the page and releases it.
- **When the first render fails**, the target gets back what it held before `mount`, and the handle does nothing from then on. Every error is a [`mariner:error`](#mariner-error) event on the target.
- **They measure** `mariner:{app}:mount`, `:update` and `:unmount` ([performance measures](#performance-measures)).
- **`hydrate`** (experimental) starts the app on HTML from the server ([server rendering](#server-rendering-experimental)).

They differ in details: [How Each Adapter Works](#how-each-adapter-works).

**Every adapter takes a `name` option.** It is the app's name in `mariner:error`, in the measures and in what its components do with [Lighthouse](../guide/lighthouse#ownership) and [Helm](../guide/helm). You rarely need it: the build gives the adapter the app's own name ([The App's Name](../guide/navigators#the-app-s-name)).

## createVueNavigator

```ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import { pinia } from 'navigator:shared'
import App from './src/App.vue'

// The props are App.vue's: defineProps<{ title?: string }>()
export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
```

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

| Option  | What it does                                                                                                                |
| ------- | --------------------------------------------------------------------------------------------------------------------------- |
| `setup` | Runs on each Vue app the navigator creates (one per mount), before it mounts. Install plugins and set app-level config here |
| `name`  | The app's name, when it is another than the app's own                                                                       |

**Props** are the component's, where TypeScript sees its type: one made with `defineComponent`, a functional component, or a `.vue` file type-checked with Golar or vue-tsc (`VueComponentProps<C>`, without Vue's own `key`, `ref`, `class` and `style`). A `declare module '*.vue'` shim says nothing to the app's own code, which then sees `AnyProps`. Give them explicitly there: `createVueNavigator<{ title?: string }>(App)`. Other apps and islands need no generic: [type generation](../guide/type-generation#vue-components) reads the `.vue` file itself (Vue's own declaration emit, else `@vue/compiler-sfc`).

## createReactNavigator

```ts
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './src/App'

export const navigator = createReactNavigator(App)
```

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

| Option | What it does                                                                                                                                                                                                                      |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `root` | Options of every root the navigator creates (`createRoot`'s and `hydrateRoot`'s: `identifierPrefix`, `onRecoverableError`, …). The server entry's `render` uses them too. Each instance adds its [id](#ids) to `identifierPrefix` |
| `name` | The app's name, when it is another than the app's own                                                                                                                                                                             |

**Props** are the component's: `function App({ title }: { title?: string })` gives `Navigator<{ title?: string }>`. Or give them explicitly: `createReactNavigator<{ title?: string }>(App)`.

For `<StrictMode>` or providers, wrap the component in one of your own:

```tsx
const NavigatorApp = (props: AppProps) => (
  <StrictMode>
    <App {...props} />
  </StrictMode>
)

export const navigator = createReactNavigator(NavigatorApp)
```

## createPreactNavigator

For Preact 11.

```ts
import { createPreactNavigator } from 'mariner-fe/navigator/preact'
import { App } from './src/App'

export const navigator = createPreactNavigator(App)
```

```ts
function createPreactNavigator<Props extends object = Record<string, never>>(
  component: ComponentType<Props>,
  options?: PreactNavigatorOptions,
): Navigator<Props>

type PreactNavigatorOptions = {
  name?: string
}
```

**Props** are the component's, as React's, or explicit: `createPreactNavigator<{ title?: string }>(App)`. For providers, wrap the component in one of your own.

## createSvelteNavigator

For Svelte 5.20 or later. Part of the adapter ships as `.svelte` source (its root component, `MarinerIsland`, Helm's `HelmLink`), which the Svelte plugin of the app's config compiles with the app's components.

```ts
import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'
import App from './src/App.svelte'

export const navigator = createSvelteNavigator(App)
```

```ts
function createSvelteNavigator<Props extends object = Record<string, never>>(
  component: Component<Props, Record<string, unknown>>,
  options?: SvelteNavigatorOptions,
): Navigator<Props>

type SvelteNavigatorOptions = {
  name?: string
  context?: ReadonlyMap<unknown, unknown>
}
```

| Option    | What it does                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------ |
| `context` | Contexts every mount starts with (`getContext(key)` in the app's components), as Svelte's `mount` takes them |
| `name`    | The app's name, when it is another than the app's own                                                        |

**Props** are the component's: `let { title }: { title?: string } = $props()` gives `Navigator<{ title?: string }>`, which [type generation](../guide/type-generation#svelte-components) reads. Or explicit: `createSvelteNavigator<{ title?: string }>(App)`.

## createSolidNavigator

For Solid 2 (`solid-js` and `@solidjs/web`). Solid's plugin in the app's config compiles its JSX. An `ssr` app's config says `solid({ ssr: true })`.

```ts
import { createSolidNavigator } from 'mariner-fe/navigator/solid'
import App from './src/App'

export const navigator = createSolidNavigator(App)
```

```ts
function createSolidNavigator<Props extends object = Record<string, never>>(
  component: Component<Props>,
  options?: SolidNavigatorOptions,
): Navigator<Props>

type SolidNavigatorOptions = {
  name?: string
}
```

**Props** are the component's: `function App(props: { title?: string })` gives `Navigator<{ title?: string }>`. Or explicit: `createSolidNavigator<{ title?: string }>(App)`.

## createLitNavigator

For Lit 3. The component is a `LitElement` class. Import the adapter before the app's elements, since it imports Lit's hydration support first. Do not define the component: the adapter does, as `mariner-{name}` ([the Lit guide](../guide/lit)).

```ts
import { createLitNavigator } from 'mariner-fe/navigator/lit'
import { App } from './src/App'

export const navigator = createLitNavigator(App)
```

```ts
function createLitNavigator<Props extends object = never, C extends LitComponent = LitComponent>(
  component: C,
  options?: LitNavigatorOptions,
): Navigator<[Props] extends [never] ? LitProps<C> : Props>

type LitComponent = typeof LitElement

type LitNavigatorOptions = {
  name?: string
}
```

**Props** are `LitProps<typeof App>`: the reactive properties the component's `static properties` declare, each optional, typed by the element's field (`declare title: string`). `state: true` ones and private or protected ones are left out. A component whose type does not say them (decorators) has its public fields that are not methods, without `LitElement`'s own. Or explicit: `createLitNavigator<{ title?: string }>(App)`.

## MarinerIsland

A `<mariner-island>` rendered by an app: another app inside this one, which the island runtime on the page mounts. Every adapter's entry exports it, and so does its `/server` twin. See [Islands Inside an App](../guide/islands#islands-inside-an-app).

::: code-group

```vue [Vue]
<MarinerIsland name="cart" :props="{ currency }" fallback="Loading the cart…" />
```

```tsx [React]
<MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />
```

```tsx [Preact]
<MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />
```

```svelte [Svelte]
<MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />
```

```tsx [Solid]
<MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />
```

```ts [Lit]
html`${MarinerIsland({ name: 'cart', props: { currency }, fallback: 'Loading the cart…' })}`
```

:::

```ts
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

| Framework | What it is                                                                       | Also takes                              |
| --------- | -------------------------------------------------------------------------------- | --------------------------------------- |
| Vue       | A component (`defineComponent`) with the props `IslandTagOptions<Name>`          | `class` and `style`, which fall through |
| React     | `MarinerIsland<Name>(props: MarinerIslandProps<Name>): ReactElement`             | `className`                             |
| Preact    | A function component                                                             | `class` or `className`                  |
| Svelte    | `Component<MarinerIslandProps>`                                                  | `class`                                 |
| Solid     | A function component                                                             | `class`                                 |
| Lit       | A directive: `MarinerIsland(options: MarinerIslandProps<Name>): DirectiveResult` | `class`                                 |

`MarinerIslandProps` is `IslandTagOptions` with the class of the last column.

- **It renders** `<mariner-island>` with the attributes `id`, `name`, `src`, `loading`, `timeout` and `props` (`JSON.stringify(props)`), each when given. Never `ssr`: on the server it renders the element with its fallback, and the app inside is client-only.
- **`name` types `props`** from the generated `MarinerIslands` map, in JSX and in a template a type checker reads (Golar, vue-tsc). A name the map lacks takes any object. Svelte's is not generic, so a Svelte template's props are not checked.
- **New `props`** reach the inner app through its `update`.
- **An app that never renders it** leaves it out of its bundle.

Who owns the element and its children: [How MarinerIsland Works](#how-marinerisland-works).

## defineNavigator

Types a navigator you write by hand, for plain JavaScript or a framework without an adapter. It returns the object unchanged, at no runtime cost.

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

```ts
function defineNavigator<T extends NavigatorOptions>(navigator: T): T
function defineNavigator<Props extends object>(navigator: NavigatorOptions<Props>): Navigator<Props>

type NavigatorOptions<Props extends object = AnyProps> = Navigator<Props>
```

- `defineNavigator<Props>({ … })` types `props` as `Props`.
- `defineNavigator({ mount(target, props) { … } })` keeps the object's own type: members beyond `mount` included, props as `mount` annotates them (else `AnyProps`).
- `mount` must return the instance's `{ update, unmount }`.

## resolveTarget

The element a navigator mounts into: `target` itself, or the first element the CSS selector matches. The adapters use it. Use it in a hand-written navigator too, so it takes the same targets and fails the same way.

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

Text for HTML: the value with `&`, `<`, `>`, `"` and `'` replaced by `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&#39;`. Use it in a hand-written navigator's `render`, whose HTML is a string ([Plain JavaScript apps](../guide/ssr-apps#plain-javascript-apps)), and for any HTML an app writes as text. It imports nothing and touches no DOM, so it runs on a server.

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

- **Any value** is `String(value)` first (a number, a boolean, an object's `toString()`). `null` and `undefined` give `''`.
- **Safe** in an element's content and in a quoted attribute value (`"…"` or `'…'`).
- **Not safe** in an unquoted attribute, inside `<script>` or `<style>`, as a tag or attribute name, or in an event handler attribute. A URL stays a URL (`javascript:` included), so check a link's scheme yourself.
- **Escape each value once**, where it goes into the HTML. What is escaped already is escaped again (`&amp;` becomes `&amp;amp;`).

It is the one helper Mariner gives for HTML: there is no template tag and no virtual DOM.

## islandHtml

A `<mariner-island>` as an HTML string, for a hand-written navigator that shows another app ([Islands Inside an App](../guide/islands#plain-javascript-islandhtml)): in its `render`, and in its `mount` through `innerHTML`. It imports nothing and touches no DOM.

```ts
function islandHtml<Name extends string = string>(options: IslandTagOptions<Name>): string
```

```ts
import { islandHtml } from 'mariner-fe/navigator'

islandHtml({ name: 'cart', props: { currency: 'EUR' }, fallback: 'Loading <cart>' })
// '<mariner-island name="cart" props="{&quot;currency&quot;:&quot;EUR&quot;}">Loading &lt;cart&gt;</mariner-island>'
```

It writes the attributes [`MarinerIsland`](#marinerisland) renders, in its order, each value through [`escapeHtml`](#escapehtml), and the `fallback` as escaped text.

Give the island new props through its `props` property (`island.props = { currency: 'USD' }`) or attribute. Never write into its children.

## useCargo

Gives the data the app's [`cargo.ts`](../guide/cargo) loaded on the server.

```ts
import { useCargo } from 'mariner-fe/navigator'

const data = useCargo<{ greeting: string; features: { darkMode: boolean } }>()
```

```ts
function useCargo<T = any>(): T
```

In a Vue component it works inside `<script setup>`, since the plugin runs after the Vue compiler:

```vue
<script setup lang="ts">
import { useCargo } from 'mariner-fe/navigator'

const data = useCargo<{ greeting: string }>()
</script>

<template>
  <div>{{ data?.greeting }}</div>
</template>
```

::: tip One value per app
Every call returns the same data. The cargo runs once per page load (in `sail dev`, and with `runtime` and `inline` cargo) or once per build (`build`). Every instance of the app on a page, every mount and every island, sees the same data.
:::

It is a compile-time function: Mariner replaces the call while it serves or builds the app ([how](#how-usecargo-works)). In an app without a cargo file it is `null`.

## mariner:error

The adapters never take the page down with them. They catch the app's errors, put back the target's content when the app cannot show, and dispatch a `mariner:error` event on the target. It bubbles, so a listener on `document` sees every app's:

```ts
document.addEventListener('mariner:error', (event) => {
  const { app, instance, phase, error, info } = event.detail
  reportToMonitoring({ app, instance, phase, error, info })
})
```

| `phase`   | What failed                                                                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mount`   | The first render (or Vue's `setup`): the app is gone, the target shows what it held before `mount`                                                                                                                 |
| `hydrate` | [Hydrating](#hydrate) the server's HTML (experimental): the app is gone, the target shows that HTML as it came. With `info: 'mismatch'` the HTML did not match: the framework rendered over it and the app runs on |
| `render`  | A later render or lifecycle hook (Vue: a watcher, an event handler too). A Vue app keeps running. A React app is gone, and the target shows what it held                                                           |
| `update`  | The handle's `update` threw                                                                                                                                                                                        |
| `unmount` | The handle's `unmount` threw                                                                                                                                                                                       |

`mount` itself throws only when the target matches nothing. An island passes the event on as `mariner-island:error` with the same phase. A hand-written navigator can dispatch the same event for its own errors.

```ts
type MountErrorDetail = {
  app: string // the app's name, or the adapter's `name` option
  instance: number // which mount of the app on this page: 1, 2, …
  phase: MountErrorPhase
  error: unknown
  info?: string // Vue's error info, React's component stack; 'mismatch' (phase hydrate)
  release?: string // the release the app runs, when the page's import map knows it
}

type MountErrorPhase = 'mount' | 'hydrate' | 'render' | 'update' | 'unmount'
type NavigatorErrorPhase = MountErrorPhase | 'lighthouse' | 'helm'
type NavigatorErrorDetail = MountErrorDetail | LighthouseErrorDetail | HelmErrorDetail
```

The types come from `mariner-fe/navigator` and every adapter's entry. The event is in `GlobalEventHandlersEventMap`.

### Lighthouse's and Helm's Errors

[Lighthouse](./lighthouse#errors) and [Helm](./helm#errors) dispatch the same event on `document` for their own errors, with a detail of their own. It has no `instance`, so check `phase` before reading it:

```ts
document.addEventListener('mariner:error', ({ detail }) => {
  if (detail.phase === 'lighthouse') report(detail.app, detail.info, detail.key, detail.error)
  else if (detail.phase === 'helm') report(detail.app, detail.info, detail.url, detail.error)
  else report(detail.app, detail.phase, detail.instance, detail.error)
})
```

| `phase`        | Its detail                                                                              |
| -------------- | --------------------------------------------------------------------------------------- |
| `'lighthouse'` | `LighthouseErrorDetail`: `{ app, phase, error, info, key?, action?, event?, release? }` |
| `'helm'`       | `HelmErrorDetail`: `{ app, phase, error, info, route?, url?, release? }`                |

`app` is `null` when it was the page itself.

## Performance Measures

The adapters and the island runtime measure what they do with `performance.measure()`. The browser's Performance panel shows each app under Timings, and a `PerformanceObserver` can send the measures to monitoring ([an example](../guide/navigators#performance-measures)).

| Name                    | From               | Measures                                                         | `detail`                           |
| ----------------------- | ------------------ | ---------------------------------------------------------------- | ---------------------------------- |
| `mariner:{app}:import`  | `<mariner-island>` | Loading the navigator module                                     | `{ app, src, id?, release? }`      |
| `mariner:{app}:mount`   | The adapters       | `mount`: until Vue mounted, until React committed the first time | `{ app, instance, id?, release? }` |
| `mariner:{app}:hydrate` | The adapters       | [`hydrate`](#hydrate) (experimental), as `mount`                 | `{ app, instance, id?, release? }` |
| `mariner:{app}:update`  | The adapters       | `update` until the new props are rendered (Vue: one per tick)    | `{ app, instance, id?, release? }` |
| `mariner:{app}:unmount` | The adapters       | `unmount`                                                        | `{ app, instance, id?, release? }` |

- **`app`** is [the app's name](../guide/navigators#the-app-s-name), or the adapter's `name` option.
- **`id`** is the `id` of the element the app mounts in (an island's), when it has one. The [preview panel](../guide/preview#the-panel) shows each instance's last times by it.
- **`release`** is there when the page knows it ([`window.__MARINER__`](#the-release-on-the-page)).

A failed mount is not measured: it is a `mariner:error`. Measuring never throws. Without `performance.measure` it does nothing.

## mariner-fe/island

Importing `mariner-fe/island` defines the [`<mariner-island>`](../guide/islands) element, unless it is defined already. It is the module `sail dev` and `sail build` serve as `mariner-island.js`, for pages that bundle it.

| Export                       | What it is                                                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mountIsland(target, opts)`  | Mounts an app in a `<mariner-island>` put into `target`, and never throws. Returns a `MountedIsland<Name>`: `{ element, ready, update, unmount }` ([From JavaScript](../guide/islands#from-javascript-mountisland)) |
| `MountIslandOptions<Name>`   | Its options: `name`, `src`, `props`, `fallback` (text or a node), `loading`, `timeout` (ms), `ssr` (the target holds the app's server HTML: hydrate it, experimental)                                               |
| `MountIslandResult`          | What `ready` settles with: `{ mounted: true }` or `{ mounted: false, phase, error }`. `phase` is an `IslandErrorPhase` or `'target'`                                                                                |
| `MarinerIslandElement<Name>` | The element's class. `props` is typed from the generated `MarinerIslands` map (`AnyProps` for a name it lacks). Set it to an object, or to a string read as the `props` attribute's JSON                            |
| `ISLAND_TAG`                 | `'mariner-island'`                                                                                                                                                                                                  |
| `islandBase()`               | The URL `name` resolves against: `{base}/{name}/navigator.js`. By default the directory of the module's own URL                                                                                                     |
| `setIslandBase(url)`         | Sets that URL (`'https://cdn.example.com/mfe/'`) for islands that start loading after the call. Needed when a bundler serves the module                                                                             |
| `IslandProps<Name>`          | The props of the app named `Name`, from `MarinerIslands`                                                                                                                                                            |
| `IslandLoading`              | `'eager' \| 'visible' \| 'idle'`                                                                                                                                                                                    |
| `IslandEventDetail`          | `mariner-island:mount`'s detail: `{ name, src, release?, hydrated? }`. `hydrated: true`: the app started on the server's HTML (experimental)                                                                        |
| `IslandErrorDetail`          | `mariner-island:error`'s detail: `{ name, src, release?, phase, error, info? }`. `info` is the adapter's, such as `'mismatch'`                                                                                      |
| `IslandErrorPhase`           | `'props' \| 'src' \| 'import' \| 'navigator' \| 'mount' \| 'hydrate' \| 'render' \| 'update' \| 'unmount'`                                                                                                          |

It re-exports [`mariner:error`](#mariner-error)'s types: `NavigatorErrorDetail`, `NavigatorErrorPhase`, `MountErrorDetail`, `MountErrorPhase`, `LighthouseErrorDetail` and `HelmErrorDetail`. It also declares the global `MarinerIslands` interface (filled by `sail generate`), `'mariner-island'` in `HTMLElementTagNameMap`, and both events in `GlobalEventHandlersEventMap`.

## Types

### Navigator

What an app exports as `navigator`.

```ts
type Navigator<Props extends object = AnyProps> = {
  mount(target: string | Element, props?: Props): MountedNavigator<Props>
  // Server rendering (experimental)
  render?(props?: Props, context?: RenderContext): Promise<RenderResult>
  hydrate?(target: string | Element, props?: Props): MountedNavigator<Props>
}
```

`target` is a CSS selector or an element. A string is always a selector (`'#app1'`, never a bare id).

`render` and `hydrate` are optional. `render` gives the app's HTML for some props on a server, and `hydrate` starts the app in the browser on that HTML instead of rendering it again. See [Server Rendering](#server-rendering-experimental).

### MountedNavigator

One mount of a navigator: what `mount()` returns.

```ts
type MountedNavigator<Props extends object = AnyProps> = {
  update(props: Props): void
  unmount(): void
  ready?: Promise<void>
}
```

| Member          | What it does                                                                                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `update(props)` | Gives the instance new props. They replace the current ones as a whole, and the app keeps its state: it is never mounted again                                        |
| `unmount()`     | Removes the instance from its element and releases it. Calling it again does nothing, and neither does `update` after it                                              |
| `ready`         | For a navigator whose first render is on the page only after `mount()` returned. Resolves once it is (or once unmounted first), rejects with the error when it failed |

React's, Preact's and Lit's handles have `ready`, and `<mariner-island>` and `mountIsland` wait for it. A navigator that renders within `mount()` (Vue's, most hand-written ones) leaves it out. See [When the First Render Is on the Page](../guide/navigators#when-the-first-render-is-on-the-page).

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

### AnyProps

The props of a navigator that does not say which it takes: any object. The default of every `Props` parameter.

```ts
type AnyProps = Record<string, unknown>
```

### RenderContext and RenderResult

What [`render`](#server-rendering-experimental) takes besides the props, and what it resolves to (experimental).

```ts
type RenderContext = {
  request?: Request // the request the page is rendered for
  signal?: AbortSignal // abort the render: it rejects
  id?: string // the id of the element the HTML goes into (the island's): the app's ids include it
  stream?: boolean // the page is written in order and takes the HTML in parts: rest may follow html
  nonce?: string // with stream: the page's CSP nonce, for the inline scripts the rest needs
}

type RenderResult = {
  html: string // the app's HTML, for the element hydrate starts on (with rest: its first part, the shell)
  head?: string // markup for the page's <head> (Svelte's <svelte:head> and Solid's useHead give it)
  rest?: AsyncIterable<string> // with context.stream: the HTML's later parts, written right after the element
}
```

`stream` is set only on a page written [in order](../guide/ssr-streaming#writing-a-page-in-order) (`sail serve --proxy`'s in-order pages, a streamed call with `inOrder`), and never for an app that [keeps its renders](../guide/ssr-caching). A navigator may ignore it and give its whole HTML.

With `rest`, the page writes each part after the island as it comes, and holds what follows the island until it ends. The iterator ends when the HTML is complete or when `signal` aborts. One that throws after its parts reports the error, and what came stays. React's server entry gives `rest` ([render](#render)). The others give none.

## Server Rendering (experimental)

::: warning Experimental
Server rendering is experimental: `render` and `hydrate` may change in a minor release.
:::

A navigator may have two more members. `render(props, context)` runs on a server and resolves to the app's HTML for those props. `hydrate(target, props)` runs in the browser on an element holding that HTML, starts the app on it instead of rendering it again, and returns the same handle as `mount`.

The adapters have both. A hand-written navigator writes its own, its HTML a string built with [`escapeHtml`](#escapehtml) ([Plain JavaScript apps](../guide/ssr-apps#plain-javascript-apps)). A navigator without them mounts as before.

You rarely call them. `ssr: true` in the app's config builds the server module ([Preparing an App](../guide/ssr-apps)), the render service calls `render`, and a [`<mariner-island ssr>`](../guide/islands#server-rendered-html-ssr) calls `hydrate`. [Server Rendering](../guide/server-rendering) is the guide.

### The Server Entries

Each adapter's entry has a twin for the server: the same function, options and types, with `render` added.

| Entry                                | Also imports                                       | Needs                              |
| ------------------------------------ | -------------------------------------------------- | ---------------------------------- |
| `mariner-fe/navigator/vue/server`    | `vue/server-renderer`                              |                                    |
| `mariner-fe/navigator/react/server`  | `react-dom/server`                                 |                                    |
| `mariner-fe/navigator/preact/server` | `preact-render-to-string`                          | `preact-render-to-string` `^6.6.0` |
| `mariner-fe/navigator/svelte/server` | `svelte/server`                                    |                                    |
| `mariner-fe/navigator/solid/server`  | the server builds of `solid-js` and `@solidjs/web` |                                    |
| `mariner-fe/navigator/lit/server`    | `@lit-labs/ssr`                                    | `@lit-labs/ssr` `^4.0.0`           |

**You do not import them.** A server build of the app takes the `/server` entry in place of the browser one, so `navigator.ts` stays as it is. Only they import a server renderer, so what a browser loads never does. In a server bundle of your own, alias the entry (Vite's `resolve.alias` in an SSR build):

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

### render

Each call renders a new app and waits for its async parts. It rejects with the app's first error, and as `context.signal` aborts.

| Framework | Renders with                                                                                                             | Waits for                                                                                      | `head`           |
| --------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ---------------- |
| Vue       | `createSSRApp`, `setup` run on it, then `renderToString`                                                                 | Async `setup` (Suspense), a router on Helm's history at the page view's location (`isReady()`) |                  |
| React     | `renderToReadableStream`, read once `allReady`. With `context.stream`: its shell as `html`, each Suspense part in `rest` | Suspense and `lazy`                                                                            |                  |
| Preact    | `renderToStringAsync` from `preact-render-to-string`                                                                     | A lazy or suspended part                                                                       |                  |
| Svelte    | `render` from `svelte/server`, awaited                                                                                   | Its async mode's `await`s                                                                      | `<svelte:head>`  |
| Solid     | `renderToStream` from `@solidjs/web`, awaited whole, without Solid's scripts                                             | Its async parts and `Loading` boundaries                                                       | `useHead`'s tags |
| Lit       | `render` from `@lit-labs/ssr` (itself experimental), collected whole                                                     | What it renders                                                                                |                  |

**State belongs to a request when it is made in `setup`** (a plugin, a store). Other state a module keeps is shared by every request the process renders. The details per framework: [What a Render Does](#what-a-render-does).

### hydrate

Call it on the element holding `render`'s HTML, with the same props:

```ts
import { navigator } from 'navigator:app1'

const app1 = navigator.hydrate!('#app1', { title: 'Compass' })
```

- **It adopts the server's nodes** (nothing is rendered again) and returns the handle `mount` returns: `update`, `unmount`, and for React, Preact, Lit and a routed Vue app `ready`.
- **It measures** `mariner:{name}:hydrate` in place of `:mount`.
- **When the HTML is not what the app renders** for these props, the framework renders over what differs, and the app runs on. The adapter dispatches [`mariner:error`](#mariner-error) with `phase: 'hydrate'` and `info: 'mismatch'` ([what counts as one](#hydration-mismatches)).
- **When the first render throws**, the app is unmounted and the element gets the server's HTML back exactly as it was. `mariner:error` says `phase: 'hydrate'`, `ready` rejects, and the handle does nothing.
- **React**: give the same `root.identifierPrefix` to the server entry and the browser one, so `useId` matches.

### Ids

Two instances of an app on one page must not give the same ids (`useId`: a label's `for`, `aria-*`), and hydrating must find the ids the server gave. So each instance adds an id to the framework's prefix:

- **In the browser** (`mount`, `hydrate`): the target's `id`. For an island, its `id` attribute: `<mariner-island id="log-2" name="logbook">`.
- **On the server** (`render`): `context.id`, the `id` of the island the HTML goes into. A renderer gives it whenever the island has one. Without it, hydrating that island finds other ids, a mismatch: Vue reports it in development, React logs it in development and keeps the server's attributes.

**Give an island an `id` when the page has two of an app that uses `useId`.** Without one (a target with no `id`, no `context.id`) the framework's own prefix stays.

| Framework | The prefix                                               | For `id="log-2"`   |
| --------- | -------------------------------------------------------- | ------------------ |
| React     | `{root.identifierPrefix}{id}-`                           | `_log-2-R_0_`      |
| Vue       | `{app.config.idPrefix or v}-{id}`, after `setup`         | `v-log-2-0`        |
| Preact    | `P-{id}`                                                 | `P-log-2-0`        |
| Svelte    | `S-{id}`, for `$props.id()`                              | `S-log-2-s1`       |
| Solid     | `solid-{id}-`, for `createUniqueId()` and hydration keys | `solid-log-2-0000` |
| Lit       | none: Lit has no ids                                     |                    |

`sail dev`'s preview pages give each island an id and pass it to `render`.

## Errors

| Message                                                                              | When                                                                             |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `mariner: no element matches the mount target "<selector>"`                          | `mount` (any adapter, or `resolveTarget`) got a selector that matches no element |
| `useCargo() was not transformed by the Mariner cargo plugin. Is the plugin enabled?` | `useCargo()` ran untransformed: the module was not built or served by Mariner    |

## Advanced

### How Each Adapter Works

What differs from [what they all do](#what-they-all-do).

**Vue**

- Each `mount` creates its own Vue app: `createApp` with a render function that renders `component` with a `shallowReactive` props object, then `setup(app)`, then `app.mount(element)`. `update` replaces that object's keys (a key the new props lack is deleted). `unmount()` calls `app.unmount()`.
- Props the component does not declare fall through as attributes, as with any Vue component.
- An error also goes to `app.config.errorHandler` (the one `setup` set, else `console.error`). One after the first render (a render, a lifecycle hook, a watcher, an event handler) is phase `render`, and the app keeps running, as Vue's own handler lets it.
- `:update` is measured until Vue rendered the new props. `hydrate` is the same with `createSSRApp`.

**React**

- Each `mount` creates its own root (`createRoot`) and renders `createElement(component, props)` into it, inside an error boundary of its own. `unmount()` calls `root.unmount()`.
- A render or lifecycle error (React logs it as usual) unmounts the root, gives the target back what it held, and is phase `mount` before the first commit, `render` after it. React renders after `mount` returns, so the event comes after it too.
- `ready` resolves at the first commit and rejects when the first render fails, so an island dispatches `mariner-island:mount` only once the app is on the page. `:mount` and `:update` are measured until React committed.
- Errors of event handlers and of effects' async work are not render errors: React does not catch them, and neither does the adapter.
- `hydrate` is the same with `hydrateRoot`.

**Preact**

- Each `mount` empties the target and renders `h(component, props)` into it with Preact's `render`, inside an error boundary of its own. Preact renders at once: the app is on the page when `mount` returns, and `ready` has resolved. `unmount()` renders `null` into the target.
- A render, effect or lifecycle error unmounts the app and gives the target back what it held: phase `mount` for the first render (`ready` rejects), `render` after it. An error of a cleanup while the app unmounts is phase `unmount`.
- `hydrate` is the same with Preact's `hydrate`.

**Svelte**

- Each `mount` empties the target and mounts the component on it with Svelte's `mount`, inside an error boundary of its own (`<svelte:boundary>`), its effects run at once (`flushSync`). The app is on the page when `mount` returns, and the handle has no `ready`. `unmount()` is Svelte's `unmount`.
- Errors are as Preact's.
- `hydrate` is the same with Svelte's `hydrate`.

**Solid**

- Each `mount` empties the target and renders the component into it with Solid's `render`, inside an error boundary of its own (`Errored`), its updates applied at once (`flush`). The app is on the page when `mount` returns, and the handle has no `ready`. `unmount()` disposes of the app and removes its nodes.
- After an `update`, what reads `props.title` follows.
- An error while the app starts is phase `mount`. One of a render, computation or effect later is phase `render`, and the app comes off the page the same way. One while it disposes is phase `unmount`.
- `hydrate` is the same with Solid's `hydrate`.

**Lit**

- The adapter defines the component, as a subclass taking the props, under the first of `mariner-{name}`, `mariner-{name}-2`, … this component has or can define in the page's registry. Another app or release with the name, or the module evaluated again, takes the next.
- Each `mount` empties the target and renders that element into it (lit-html's `render`). Lit updates asynchronously, so `ready` resolves once the element's first update ended. `unmount()` removes the element.
- After an `update`, a property left out goes back to the element's own default (what its constructor set).
- An error of the element's update while it starts (its constructor, its first render) is phase `mount` and rejects `ready`. One of a later update is phase `render`, and the app runs on. Only the root element's updates are reported, not an error of an element inside it.
- `hydrate` is `@lit-labs/ssr-client`'s `hydrate` of the element's template, then each element's declarative shadow root as it is defined. It takes the tag the server wrote.

### How MarinerIsland Works

The app owns the element and its attributes, and the island runtime its children. The framework never renders the children again:

| Framework | The `fallback`                                                                                                                                                                        | New `props`                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Vue       | A text child when it mounts the component and on the server (read once, in `setup`). None while it hydrates, so it leaves the island's children as they are                           | The `props` attribute (the `^props` binding)                                                                   |
| React     | `dangerouslySetInnerHTML`, escaped, on the server and while hydrating (the same object on every render, with `suppressHydrationWarning`). Text on an island it creates in the browser | React 19: the element's `props` property, set to the JSON once the element is defined. React 18: the attribute |
| Preact    | As React's, without the warning's attribute                                                                                                                                           | The `props` property, as React 19                                                                              |
| Svelte    | It writes the element once (the server's HTML, or a mount's, as raw HTML) and never looks inside it                                                                                   | An effect sets each attribute as it changes                                                                    |
| Solid     | A text child, read once                                                                                                                                                               | Each attribute is a binding of its own                                                                         |
| Lit       | Static text of the element's template, escaped (the first render's), so a later render never touches the children                                                                     | Each attribute is a part of its template                                                                       |

The island takes the property as it takes the attribute. React and Preact set text on an island they create in the browser, so [Trusted Types](../guide/csp#trusted-types) refuse nothing. Lit's `class` is in the app's shadow root: the inner app's CSS, injected into the document, does not reach it there.

### How useCargo Works

`useCargo()` throws at runtime if it was not transformed. The `resolveCargo` Vite plugin replaces the calls with the app's data from the `virtual:mariner-cargo` virtual module, and with `null` in an app that has no cargo file (unless its cargo mode is `page`: the page may give it one).

| Where                | Replacement                                                                                                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Dev                  | `import __mariner_cargo__ from "virtual:mariner-cargo?root=..."`: the cargo runs on every page load                     |
| Build, `build` cargo | The same virtual module import: the data, run once at build time, is in the code                                        |
| Build, `runtime`     | The virtual module re-exports `/{rootBase}/{app}/cargo-data.js`, answered by `sail serve` per request                   |
| Build, `inline`      | The virtual module exports `__MARINER_CARGO__`, the first line of `navigator.js`, filled in by `sail serve` per request |

See [Cargo Modes](../guide/cargo#cargo-modes).

### What a Render Does

- **Vue** rejects with the app's first error, even one Vue would only log (the app's own `errorHandler` still gets it). An abort rejects at once, but Vue cannot stop a render: it runs on, and its HTML is dropped.
- **A router and a pinia a Vue module keeps** are per page view in a server build: its `createRouter` and `createPinia` make one for each (`pageViewRouter`, `pageViewPinia`, exported by `/vue/server` for the build's modules: [vue-router and Pinia on the server](../guide/ssr-state-and-routes#vue-router-and-pinia-on-the-server)). A router whose guard redirected renders nothing (`html: ''`): the island's redirect.
- **React** rejects with the app's first error, one inside a Suspense boundary too, and an abort ends the render.
- **Svelte** cannot stop a render on an abort either: its HTML is dropped.
- **Solid** writes no serialized data: what a component awaited, it computes again while hydrating. The nonce is given to Solid. A server build takes Solid's server builds, its components compiled for the server by Solid's plugin made with `{ ssr: true }`.
- **Lit** writes the element under the tag this process gave the component. The process's registry is `@lit-labs/ssr`'s DOM shim's, so another app or release with the name takes `mariner-{name}-2`. Each element's shadow DOM is a declarative shadow root (clonable), and elements inside another are marked `defer-hydration`. An element runs its constructor, `willUpdate` and `render`, and no `connectedCallback`, `firstUpdated` or `updated`. Lit cannot stop a render: its result is dropped. A server build takes the `node/` builds of `lit-html` and `@lit/reactive-element`.

`render` names the app as `mount` does (`name`, for Lighthouse's bindings). With [`installServerRuntimes()`](./server/rendering#a-renderer-of-your-own), which the renderers call, `mariner-fe/lighthouse` and `mariner-fe/helm` are each page view's own ([Lighthouse on the server](../guide/ssr-state-and-routes#lighthouse-on-the-server)). `context.request` is passed through: the adapters do not read it.

### Hydration Mismatches

What each adapter reports as `info: 'mismatch'`, and what it corrects without a word:

- **Vue** reports in development builds only. A production build logs one line, which the adapter cannot see. The warning still goes to the app's `warnHandler`, else the console.
- **React** reports each recoverable error of the root, and still passes it to `root.onRecoverableError`, else to React's default report.
- **Preact** reports an element it had to create, finding none of its tag in the server's HTML. Other text it corrects silently, and it keeps the server's attributes.
- **Svelte** reports HTML it could not take: it throws it away and mounts the app again in its place. Other text, and another `{#if}` branch, it corrects silently.
- **Solid** reports a server node with the instance's key it did not claim once its hydration ended, a hydration that threw, or a target with no server HTML of Solid's. The app is rendered again in its place.
- **Lit** reports a structure it cannot take (another template, another element's tag, an update that throws while hydrating, the hydration support imported after Lit), or a target with no server HTML of Lit's. The app is rendered again in its place. A value that differs is not reported: the server's stays until the element updates.

**A Vue app with a store or a router** does more before it hydrates, after `setup`:

- Its pinia (`app.use(pinia)`) gets the stores of the page's `<script type="application/json" data-mariner="pinia" data-app="{name}">` it does not hold yet.
- With a router (`app.use(router)`) it hydrates once `router.isReady()`, so it finds the route the server rendered. Its handle has `ready` then (rejecting when hydrating failed), the measure comes after it, and an `unmount` meanwhile means it never mounts.

### The Release on the Page

Mariner's scripts keep what they know of the page in `window.__MARINER__`. Its type is `MarinerPage`, from `mariner-fe/navigator`.

```ts
type MarinerPage = {
  releases?: Record<string, string>
  cargo?: Record<string, 'build' | 'runtime' | 'inline' | 'page'>
  island?: { url: string; integrity?: string; version: string } // MarinerIslandRuntime
  nonce?: string
  lighthouse?: {
    record?: boolean
    initial?: Record<string, unknown>
    actions?: Record<string, string[]>
    tasks?: Record<string, string[]>
  }
  helm?: {
    base?: string
    routes?: Record<string, Record<string, string>> // app → name → pattern
    params?: Record<string, Record<string, Record<string, 'number' | 'string' | string[]>>> // app → name → param
  }
}
```

| Key                                        | Set by                              | What it is for                                                                                                                                                                                                                                        |
| ------------------------------------------ | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `releases`                                 | `importmap.js` of a build           | The release each app runs (`{ app1: '20261206-1408-3f2a9c1d' }`): the live ones, those `sail serve` chose for the request (a canary's side, an override), or a `?mariner=` override. It goes into `mariner:error`, the island events and the measures |
| `cargo`                                    | `importmap.js` of a build           | Each app's [cargo mode](../guide/cargo#cargo-modes) (the apps with a cargo). `<mariner-island>` preloads a `runtime` app's `cargo-data.js` with its `navigator.js`                                                                                    |
| `island`                                   | Every `importmap.js`                | The [island runtime](../guide/islands#the-stable-name-or-the-hashed-one) its dir serves: a build's content-hashed copy with its integrity, or `sail dev`'s readable one                                                                               |
| `nonce`                                    | You                                 | The page's CSP nonce, for a page without `<meta property="csp-nonce">` ([CSP](../guide/csp#where-mariner-finds-the-nonce))                                                                                                                            |
| `lighthouse.record`                        | `sail dev`'s `importmap.js`         | [Lighthouse](../guide/lighthouse#the-overlay) logs writes and events from the page's start, for the overlay                                                                                                                                           |
| `lighthouse.initial`, `.actions`, `.tasks` | Every `importmap.js`                | Each beacon's literal `initial` and its action and task names, so a beacon read before its app has loaded has its value and its actions ([Before the Definition](../guide/lighthouse#before-the-definition))                                          |
| `helm.base`                                | You, before the first app uses Helm | The [page base](../guide/helm#the-page-base) of the apps' routes                                                                                                                                                                                      |
| `helm.routes`, `helm.params`               | Every `importmap.js`                | The apps' named routes and the types of their params, so [`href`](./helm#href) knows the routes of apps that are not on the page                                                                                                                      |

Without `importmap.js`, and in `sail dev`, there is no `release` in the errors and measures. See [The Release](../guide/navigators#the-release).

### Migrating from 1.x/2.x (contract v1)

| Contract v1                                                                        | Contract v2                                                                                   |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `createVueNavigator(app)` from `mariner-fe/navigator`, `app` from `createApp(App)` | `createVueNavigator(App, { setup: (app) => app.use(pinia) })` from `mariner-fe/navigator/vue` |
| `createReactNavigator(createRoot, App)` from `mariner-fe/navigator`                | `createReactNavigator(App)` from `mariner-fe/navigator/react`                                 |
| `navigator.mount('app3')` (React: an id), `navigator.mount('#app1')` (Vue)         | `navigator.mount('#app3')`: a selector (or an element) for every navigator                    |
| `navigator.unmount()`                                                              | `const app = navigator.mount('#app3')`, then `app.unmount()`                                  |
| (none)                                                                             | `app.update({ title: 'Hi' })`                                                                 |
| One instance per navigator                                                         | One instance per mount                                                                        |
| Hand-written: `{ mount(id), unmount() }`                                           | `defineNavigator({ mount(target, props) { …; return { update, unmount } } })`                 |

`useCargo` stays in `mariner-fe/navigator`. The [Navigators guide](../guide/navigators#migrating-from-1-x-2-x-contract-v1) shows the code before and after.
