# Navigator API

The navigator contract (v2), its framework adapters and `useCargo`, in thirteen entries:

| Entry                                | Exports                                                                                                                                                                                                            | Imports                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `mariner-fe/navigator`               | `Navigator`, `MountedNavigator`, `NavigatorProps`, `AnyProps`, `RenderContext`, `RenderResult`, `NavigatorOptions`, `defineNavigator`, `resolveTarget`, `escapeHtml`, `islandHtml`, `IslandTagOptions`, `useCargo` | nothing                                                       |
| `mariner-fe/navigator/vue`           | `createVueNavigator`, `VueNavigatorOptions`, `VueComponentProps`, `MarinerIsland`, `IslandTagOptions`, and the contract's types                                                                                    | `vue`                                                         |
| `mariner-fe/navigator/react`         | `createReactNavigator`, `ReactNavigatorOptions`, `MarinerIsland`, `MarinerIslandProps`, `IslandTagOptions`, and the contract's types                                                                               | `react`, `react-dom/client`                                   |
| `mariner-fe/navigator/vue/server`    | The same as `/vue`, its navigators with [`render`](#server-rendering-experimental) (experimental)                                                                                                                  | `vue`, `vue/server-renderer`                                  |
| `mariner-fe/navigator/react/server`  | The same as `/react`, its navigators with [`render`](#server-rendering-experimental) (experimental)                                                                                                                | `react`, `react-dom/client`, `react-dom/server`               |
| `mariner-fe/navigator/preact`        | `createPreactNavigator`, `PreactNavigatorOptions`, `MarinerIsland`, `MarinerIslandProps`, `IslandTagOptions`, and the contract's types                                                                             | `preact`, `preact/hooks`                                      |
| `mariner-fe/navigator/preact/server` | The same as `/preact`, its navigators with [`render`](#server-rendering-experimental) (experimental)                                                                                                               | `preact`, `preact/hooks`, `preact-render-to-string`           |
| `mariner-fe/navigator/svelte`        | `createSvelteNavigator`, `SvelteNavigatorOptions`, `MarinerIsland`, `MarinerIslandProps`, `IslandTagOptions`, and the contract's types                                                                             | `svelte` (its `.svelte` components the app's Svelte compiles) |
| `mariner-fe/navigator/svelte/server` | The same as `/svelte`, its navigators with [`render`](#server-rendering-experimental) (experimental)                                                                                                               | `svelte`, `svelte/server`                                     |
| `mariner-fe/navigator/solid`         | `createSolidNavigator`, `SolidNavigatorOptions`, `MarinerIsland`, `MarinerIslandProps`, `IslandTagOptions`, and the contract's types                                                                               | `solid-js`, `@solidjs/web`                                    |
| `mariner-fe/navigator/solid/server`  | The same as `/solid`, its navigators with [`render`](#server-rendering-experimental) (experimental)                                                                                                                | `solid-js`, `@solidjs/web` (their server builds)              |
| `mariner-fe/navigator/lit`           | `createLitNavigator`, `LitNavigatorOptions`, `LitProps`, `LitComponent`, `MarinerIsland`, `MarinerIslandProps`, `IslandTagOptions`, and the contract's types                                                       | `lit`, `@lit-labs/ssr-client`                                 |
| `mariner-fe/navigator/lit/server`    | The same as `/lit`, its navigators with [`render`](#server-rendering-experimental) (experimental)                                                                                                                  | `lit`, `@lit-labs/ssr-client`, `@lit-labs/ssr`                |

`mariner-fe/navigator` is bundled into every app and imports no framework. Each adapter imports its own, so a React app never resolves `vue` and a Vue app never resolves `react`. `vue` (`^3.3.0`), `react` and `react-dom` (`>=18.0.0`), `preact` (`^11.0.0`), `preact-render-to-string` (`^6.6.0`, for a server build), `svelte` (`^5.20.0`), `solid-js` and `@solidjs/web` (`^2.0.0`), `lit` (`^3.0.0`), `@lit-labs/ssr-client` (`^1.1.0`) and `@lit-labs/ssr` (`^4.0.0`, for a server build) are optional peer dependencies of `mariner-fe`: install the one your app uses. The `/server` entries are for a server build of an app; only they import a server renderer, so what a browser loads never does.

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
  stream?: boolean // the page is written in order and takes the HTML in parts: rest may follow html
  nonce?: string // with stream: the page's CSP nonce, for the inline scripts the rest needs
}

type RenderResult = {
  html: string // the app's HTML, for the element hydrate starts on (with rest: its first part, the shell)
  head?: string // markup for the page's <head> (the adapters give none yet)
  rest?: AsyncIterable<string> // with context.stream: the HTML's later parts, written right after the element
}
```

`stream` is set only on a page written in order ([in order](../guide/server-rendering#in-order): `sail serve --proxy`'s in-order pages, a streamed call with `inOrder`), never for an app that [keeps its renders](../guide/server-rendering#caching-per-microfrontend). A navigator may ignore it and give its whole HTML. With `rest`, the page writes each part after the island as it comes and holds what follows the island until it ends; the iterator ends when the HTML is complete or when `signal` aborts, and one that throws after its parts reports the error (what came stays). React's server entry gives it ([render](#render)); Vue's and a plain navigator's give none.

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

| Option  | Description                                                                                                                                                                                                                                                                                                                  |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup` | Runs on each Vue app the navigator creates (one per mount), before it mounts: install plugins and set app-level config (`(app) => app.use(pinia)`)                                                                                                                                                                           |
| `name`  | The app's name in [`mariner:error`](#mariner-error), the [performance measures](#performance-measures) and [Lighthouse](../guide/lighthouse#ownership)'s bindings (`useLighthouse` in its components). Default: the app's own name, which the build gives the adapter ([The App's Name](../guide/navigators#the-app-s-name)) |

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

| Option | Description                                                                                                                                                                                                                                                                                                                  |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `root` | Options of every root the navigator creates (`createRoot(element, root)`, `hydrateRoot`'s too: `identifierPrefix`, `onRecoverableError`, …). Each instance adds its [id](#ids) to `identifierPrefix`; the server entry's `render` uses it too                                                                                |
| `name` | The app's name in [`mariner:error`](#mariner-error), the [performance measures](#performance-measures) and [Lighthouse](../guide/lighthouse#ownership)'s bindings (`useLighthouse` in its components). Default: the app's own name, which the build gives the adapter ([The App's Name](../guide/navigators#the-app-s-name)) |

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

## createPreactNavigator

A navigator rendering a Preact component. From `mariner-fe/navigator/preact` (Preact 11).

```ts
import { createPreactNavigator } from 'mariner-fe/navigator/preact'
import { App } from './src/App'

export const navigator = createPreactNavigator(App)
```

### Signature

```ts
function createPreactNavigator<Props extends object = Record<string, never>>(
  component: ComponentType<Props>,
  options?: PreactNavigatorOptions,
): Navigator<Props>

type PreactNavigatorOptions = {
  name?: string
}
```

| Option | Description                                                                                                                                                                                                                                                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name` | The app's name in [`mariner:error`](#mariner-error), the [performance measures](#performance-measures) and the bindings (`mariner-fe/lighthouse/preact`, `mariner-fe/helm/preact`). Default: the app's own name, which the build gives the adapter ([The App's Name](../guide/navigators#the-app-s-name)) |

### Behavior

- Each `mount` empties the target and renders `h(component, props)` into it with Preact's `render`, inside an error boundary of its own. Preact renders at once: the app is on the page when `mount` returns, and `ready` has resolved
- `update(props)` renders it again with the new props; the component keeps its state
- `unmount()` renders `null` into the target
- A render, effect or lifecycle error unmounts the app, gives the target back what it held before `mount`, and dispatches [`mariner:error`](#mariner-error): phase `mount` for the first render, `render` after it; `ready` rejects when the first render failed. An error of a cleanup while the app unmounts is phase `unmount`
- It measures `mariner:{name}:mount`, `:update` and `:unmount`
- `hydrate(target, props)` (experimental) is the same with Preact's `hydrate`: it adopts the HTML [`render`](#server-rendering-experimental) gave for these props and measures `mariner:{name}:hydrate`

### Props

The component's props (`function App({ title }: { title?: string })` gives `Navigator<{ title?: string }>`), or given explicitly: `createPreactNavigator<{ title?: string }>(App)`. For providers, wrap the component in one of your own.

## createSvelteNavigator

A navigator rendering a Svelte component. From `mariner-fe/navigator/svelte` (Svelte 5.20 or later). Part of the adapter ships as `.svelte` source (its root component, `MarinerIsland`, Helm's `HelmLink`): the app's config needs the Svelte plugin (`@sveltejs/vite-plugin-svelte`), which compiles them with the app's components.

```ts
import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'
import App from './src/App.svelte'

export const navigator = createSvelteNavigator(App)
```

### Signature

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

| Option    | Description                                                                                                                                                                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`    | The app's name in [`mariner:error`](#mariner-error), the [performance measures](#performance-measures) and the bindings (`mariner-fe/lighthouse/svelte`, `mariner-fe/helm/svelte`). Default: the app's own name, which the build gives the adapter ([The App's Name](../guide/navigators#the-app-s-name)) |
| `context` | Contexts every mount starts with (`getContext(key)` in the app's components), as Svelte's `mount` takes them                                                                                                                                                                                              |

### Behavior

- Each `mount` empties the target and mounts the component on it with Svelte's `mount`, inside an error boundary of its own (`<svelte:boundary>`), its effects run at once (`flushSync`): the app is on the page when `mount` returns. The handle has no `ready`
- `update(props)` gives the component the new props as a whole (a key left out is gone); it keeps its state
- `unmount()` unmounts it with Svelte's `unmount`
- A render, effect or lifecycle error unmounts the app, gives the target back what it held before `mount`, and dispatches [`mariner:error`](#mariner-error): phase `mount` for the first render, `render` after it. An error of a cleanup while the app unmounts is phase `unmount`
- It measures `mariner:{name}:mount`, `:update` and `:unmount`
- `hydrate(target, props)` (experimental) is the same with Svelte's `hydrate`: it adopts the HTML [`render`](#server-rendering-experimental) gave for these props and measures `mariner:{name}:hydrate`

### Props

The component's props (`let { title }: { title?: string } = $props()` in `App.svelte` gives `Navigator<{ title?: string }>`; [type generation](../guide/type-generation#svelte-components) reads them), or given explicitly: `createSvelteNavigator<{ title?: string }>(App)`.

## createSolidNavigator

A navigator rendering a Solid component. From `mariner-fe/navigator/solid` (Solid 2: `solid-js` and `@solidjs/web`). The app's config has Solid's plugin (`@solidjs/vite-plugin`), which compiles its JSX; an `ssr` app's says `solid({ ssr: true })`.

```ts
import { createSolidNavigator } from 'mariner-fe/navigator/solid'
import App from './src/App'

export const navigator = createSolidNavigator(App)
```

### Signature

```ts
function createSolidNavigator<Props extends object = Record<string, never>>(
  component: Component<Props>,
  options?: SolidNavigatorOptions,
): Navigator<Props>

type SolidNavigatorOptions = {
  name?: string
}
```

| Option | Description                                                                                                                                                                                                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name` | The app's name in [`mariner:error`](#mariner-error), the [performance measures](#performance-measures) and the bindings (`mariner-fe/lighthouse/solid`, `mariner-fe/helm/solid`). Default: the app's own name, which the build gives the adapter ([The App's Name](../guide/navigators#the-app-s-name)) |

### Behavior

- Each `mount` empties the target and renders the component into it with Solid's `render`, inside an error boundary of its own (`Errored`), its updates applied at once (`flush`): the app is on the page when `mount` returns. The handle has no `ready`
- `update(props)` gives the component the new props as a whole (a key left out is gone): what reads `props.title` follows; it keeps its state
- `unmount()` disposes of the app (its nodes removed)
- An error while the app starts gives the target back what it held before `mount` and dispatches [`mariner:error`](#mariner-error) with phase `mount`; an error of a render, computation or effect later is phase `render`, and the app comes off the page the same way. An error while it disposes is phase `unmount`
- It measures `mariner:{name}:mount`, `:update` and `:unmount`
- `hydrate(target, props)` (experimental) is the same with Solid's `hydrate`: it adopts the HTML [`render`](#server-rendering-experimental) gave for these props and measures `mariner:{name}:hydrate`

### Props

The component's props (`function App(props: { title?: string })` gives `Navigator<{ title?: string }>`), or given explicitly: `createSolidNavigator<{ title?: string }>(App)`.

## createLitNavigator

A navigator rendering a Lit component, a `LitElement` class. From `mariner-fe/navigator/lit` (Lit 3: `lit`, and `@lit-labs/ssr-client`, the hydration support it imports first). No Vite plugin. Import the adapter before the app's elements, and do not define the component: the adapter does ([the Lit guide](../guide/lit)).

```ts
import { createLitNavigator } from 'mariner-fe/navigator/lit'
import { App } from './src/App'

export const navigator = createLitNavigator(App)
```

### Signature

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

| Option | Description                                                                                                                                                                                                                                                                                                                                      |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name` | The app's name in [`mariner:error`](#mariner-error), the [performance measures](#performance-measures) and the bindings (`mariner-fe/lighthouse/lit`, `mariner-fe/helm/lit`), and in its element's tag (`mariner-{name}`). Default: the app's own name, which the build gives the adapter ([The App's Name](../guide/navigators#the-app-s-name)) |

### Behavior

- The adapter defines the component, as a subclass taking the props, under `mariner-{name}`: the first of `mariner-{name}`, `mariner-{name}-2`, … this component has or can define in the page's registry (another app or release with the name, or the module evaluated again, takes the next)
- Each `mount` empties the target and renders that element into it (lit-html's `render`). Lit updates asynchronously: the handle's `ready` resolves once the element's first update ended
- `update(props)` gives the element the new props as a whole: a property left out goes back to the element's own default (what its constructor set); it keeps its state
- `unmount()` removes the element (its nodes)
- An error of the element's update while it starts (its constructor, its first render) gives the target back what it held before `mount`, dispatches [`mariner:error`](#mariner-error) with phase `mount` and rejects `ready`; an error of a later update is phase `render`, and the app runs on. Only the root element's updates are reported (not an error of an element inside it)
- It measures `mariner:{name}:mount`, `:update` and `:unmount`
- `hydrate(target, props)` (experimental) adopts the HTML [`render`](#server-rendering-experimental) gave for these props: `@lit-labs/ssr-client`'s `hydrate` of the element's template, then each element's declarative shadow root as it is defined. It takes the tag the server wrote, and measures `mariner:{name}:hydrate`

### Props

`LitProps<typeof App>`: the reactive properties the component's `static properties` declare, each optional, its type the element's field's (`declare title: string`), `state: true` ones and private or protected ones left out. A component whose type does not say them (decorators): its public fields that are not methods, `LitElement`'s own left out. Or given explicitly: `createLitNavigator<{ title?: string }>(App)`.

## MarinerIsland

A `<mariner-island>` rendered by a Vue, React, Preact, Svelte, Solid or Lit app: another app inside this one, which the island runtime on the page mounts ([Islands Inside an App](../guide/islands#islands-inside-an-app)). From `mariner-fe/navigator/vue`, `mariner-fe/navigator/react`, `mariner-fe/navigator/preact`, `mariner-fe/navigator/svelte`, `mariner-fe/navigator/solid` and `mariner-fe/navigator/lit`; their `/server` entries export the same component.

```vue
<MarinerIsland name="cart" :props="{ currency }" fallback="Loading the cart…" />
```

```tsx
<MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />
```

```ts
html`${MarinerIsland({ name: 'cart', props: { currency }, fallback: 'Loading the cart…' })}`
```

### Signature

Vue's is a component (`defineComponent`) with the props `IslandTagOptions<Name>`, generic in `Name`. Preact's is a function component whose props are `IslandTagOptions<Name> & { class?: string; className?: string }`. Svelte's is a component (`Component<MarinerIslandProps>`, `IslandTagOptions & { class?: string }`; not generic: a Svelte template's props are not checked against `MarinerIslands`). Solid's is a function component whose props are `IslandTagOptions<Name> & { class?: string }` (`MarinerIslandProps`). Lit's is a directive, `MarinerIsland(options: MarinerIslandProps<Name>): DirectiveResult`, its options the same. React's:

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
- The app owns the element and its attributes, the island runtime its children: the framework never renders them again. Vue renders the `fallback` as a text child when it mounts the component and on the server (read once, in `setup`), and none when it hydrates, so it leaves the island's children as they are. React and Preact set the escaped `fallback` as `dangerouslySetInnerHTML` on the server and while hydrating (the same object on every render; React with `suppressHydrationWarning`), and as text on an island they create in the browser, so [Trusted Types](../guide/csp#trusted-types) refuse nothing. Svelte writes the element once (the server's HTML, or a mount's, as raw HTML) and never looks inside it. Lit's template writes the element with the escaped `fallback` as its static text (the first render's), so a later render never touches its children
- New `props`: Vue, Svelte, Solid and Lit write the `props` attribute (Vue the `^props` binding, Svelte an effect setting each attribute as it changes, Solid each attribute as its own binding, Lit each attribute as a part of its template); React 19 and Preact set the element's `props` property to the JSON once the element is defined, which the island takes as it takes the attribute; React 18 writes the attribute. The island calls the app's `update`
- Vue's `class` and `style` fall through to the element; React takes `className`, Preact `class` or `className`, Svelte, Solid and Lit `class`. Lit's is in the app's shadow root: the inner app's CSS, injected into the document, does not reach it there
- On the server it renders the element with its fallback: the app inside is client-only
- An app that never renders it leaves it out of its bundle (its definition is pure)

## Server Rendering (experimental)

::: warning Experimental
Server rendering is experimental: `render` and `hydrate` may change in a minor release.
:::

A navigator may have two more members: `render(props, context)`, run on a server, resolves to the app's HTML for those props; `hydrate(target, props)`, run in the browser on an element holding that HTML, starts the app on it instead of rendering it again, and returns the same handle as `mount`. Both are optional: a navigator without them mounts as before. The adapters have both; a hand-written navigator writes its own, its HTML a string built with [`escapeHtml`](#escapehtml) ([Plain JavaScript apps](../guide/server-rendering#plain-javascript-apps)).

### The Server Entries

`mariner-fe/navigator/vue/server`, `mariner-fe/navigator/react/server`, `mariner-fe/navigator/preact/server`, `mariner-fe/navigator/svelte/server`, `mariner-fe/navigator/solid/server` and `mariner-fe/navigator/lit/server` are drop-in replacements for the browser entries: the same `createVueNavigator`, `createReactNavigator`, `createPreactNavigator`, `createSvelteNavigator`, `createSolidNavigator` and `createLitNavigator`, the same options and types, with `render` added. A server build of the app resolves `mariner-fe/navigator/vue` (or `/react`, `/preact`, `/svelte`) to its `/server` entry, so `navigator.ts` stays as it is. Mariner's server build will do that; until it does, alias the entry in a server bundle of your own (Vite's `resolve.alias` in an SSR build):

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

The browser entries have `hydrate` but never import `vue/server-renderer`, `react-dom/server`, `preact-render-to-string`, `svelte/server`, Solid's `renderToStream` or `@lit-labs/ssr`.

### render

|                  | `createVueNavigator` (`/vue/server`)                                                            | `createReactNavigator` (`/react/server`)                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Renders          | A new app per call (`createSSRApp`), `setup` run on it, then `renderToString`                   | `renderToReadableStream`, read once `allReady`; with `context.stream` its shell as `html`, each Suspense part as it resolves in `rest` |
| Waits for        | Async `setup` (Suspense), a router on Helm's history at the page view's location (`isReady()`)  | Suspense and `lazy`                                                                                                                    |
| Rejects with     | The app's first error, even one Vue would only log (the app's own `errorHandler` still gets it) | The app's first error, one inside a Suspense boundary too                                                                              |
| `context.signal` | Rejects as it aborts (Vue cannot stop a render: it runs on, its HTML dropped)                   | Aborts the render: rejects                                                                                                             |
| Ids              | `useId` with `app.config.idPrefix` and `context.id` ([Ids](#ids))                               | `useId` with `root.identifierPrefix` and `context.id`                                                                                  |

Preact's (`/preact/server`): `renderToStringAsync` from `preact-render-to-string`, so a lazy or suspended part resolves first; it rejects with the app's first error and as `context.signal` aborts; its ids count from `P-{context.id}` ([Ids](#ids)).

Svelte's (`/svelte/server`): `render` from `svelte/server`, awaited (its async mode's `await`s resolved), the component's `<svelte:head>` as the result's `head`; it rejects with the app's first error and as `context.signal` aborts (Svelte cannot stop a render: its HTML is dropped); its `$props.id()` ids count from `S-{context.id}` ([Ids](#ids)).

Solid's (`/solid/server`): `renderToStream` from `@solidjs/web`, awaited whole (its async parts and `Loading` boundaries resolved), without Solid's scripts (no serialized data: what a component awaited it computes again while hydrating), `useHead`'s tags as the result's `head`, the nonce given to Solid; it rejects with the app's first error and as `context.signal` aborts; its hydration keys and `createUniqueId()` count from `solid-{context.id}-` ([Ids](#ids)). A server build takes Solid's server builds of `solid-js` and `@solidjs/web`, its components compiled for the server by Solid's plugin made with `{ ssr: true }`.

Lit's (`/lit/server`; `@lit-labs/ssr`, itself experimental): `@lit-labs/ssr`'s `render` of the element's template, collected whole (`collectResult`): the element under the tag this process gave the component (`mariner-{name}`; the process's registry is `@lit-labs/ssr`'s DOM shim's, so another app or release with the name takes `mariner-{name}-2`), each element's shadow DOM as a declarative shadow root (clonable), elements inside another marked `defer-hydration`. An element runs its constructor, `willUpdate` and `render` (no `connectedCallback`, `firstUpdated` or `updated`). It rejects with the app's first error and as `context.signal` aborts (Lit cannot stop a render: its result is dropped). Lit has no ids to prefix. A server build takes the `node/` builds of `lit-html` and `@lit/reactive-element`.

Each call renders a new app, so a plugin or store made in `setup` belongs to that request; other state a module keeps is shared by every request the process renders. A router and a pinia the module keeps are the exception in a server build: its `createRouter` and `createPinia` make one per page view (`pageViewRouter`, `pageViewPinia`, exported by `/vue/server` for the build's modules; [vue-router and Pinia on the server](../guide/server-rendering#vue-router-and-pinia-on-the-server)). A router whose guard redirected renders nothing (`html: ''`): the island's redirect. `render` names the app as `mount` does (`name`, for Lighthouse's bindings). With `installServerRuntimes()` (the renderers call it), `mariner-fe/lighthouse` and `mariner-fe/helm` are each page view's own ([Lighthouse on the server](../guide/server-rendering#lighthouse-on-the-server)). `context.request` is passed through; the adapters do not read it.

### hydrate

Call it on the element holding `render`'s HTML, with the same props:

```ts
import { navigator } from 'navigator:app1'

const app1 = navigator.hydrate!('#app1', { title: 'Compass' })
```

- It adopts the server's nodes (nothing is rendered again) and returns the handle `mount` returns: `update`, `unmount`, and for React, Preact and Lit `ready`
- Vue, after `setup`: the app's pinia (`app.use(pinia)`) gets the stores of the page's `<script type="application/json" data-mariner="pinia" data-app="{name}">` it does not hold yet, and an app with a router (`app.use(router)`) hydrates once `router.isReady()`, so it finds the route the server rendered: its handle has `ready` then (rejecting when hydrating failed), the measure comes after it, and an `unmount` meanwhile means it never mounts
- It measures `mariner:{name}:hydrate` in place of `:mount`
- A mismatch (the HTML is not what the app renders for these props): the framework renders over what differs, and the adapter dispatches [`mariner:error`](#mariner-error) with `phase: 'hydrate'` and `info: 'mismatch'`. The app runs on. Vue reports a mismatch in development builds only (its production build logs one line, which the adapter cannot see); the warning still goes to the app's `warnHandler`, else the console. React's is each recoverable error of the root, still passed to `root.onRecoverableError`, else to React's default report. Preact's is an element it had to create, finding none of its tag in the server's HTML (other text it corrects without a word, and it keeps the server's attributes). Svelte's is HTML it could not take: it throws it away and mounts the app again in its place (other text and another `{#if}` branch it corrects without a word). Solid's is a server node with the instance's key it did not claim once its hydration ended, a hydration that threw, or a target with no server HTML of Solid's: the app is rendered again in its place. Lit's is a structure it cannot take (another template, another element's tag, an update that throws while hydrating, the hydration support imported after Lit) or a target with no server HTML of Lit's: the app is rendered again in its place; a value that differs Lit keeps as the server wrote it until the element updates, without an error
- A failure (the first render throws): the app is unmounted, the element gets the server's HTML back exactly as it was (the adapter keeps a copy before hydrating), `mariner:error` says `phase: 'hydrate'`, `ready` rejects (React's, a routed Vue app's), and the handle does nothing
- React: give the same `root.identifierPrefix` to the server entry and the browser one, so `useId` matches

### Ids

Two instances of an app on one page must not give the same ids (`useId`: a label's `for`, `aria-*`), and hydrating must find the ids the server gave. Each instance adds an id to the framework's prefix:

- In the browser (`mount`, `hydrate`): the target's `id`. For an island, its `id` attribute: `<mariner-island id="log-2" name="logbook">`
- On the server (`render`): `context.id`, the `id` of the island the HTML goes into. A renderer gives it whenever the island has one; without it, hydrating that island finds other ids (a mismatch: Vue reports it in development, React logs it in development and keeps the server's attributes)
- React's ids get `{root.identifierPrefix}{id}-` (`_log-2-R_0_`), Vue's `{app.config.idPrefix or v}-{id}` (`v-log-2-0`; a prefix `setup` set comes first), Preact's count from `P-{id}` (`P-log-2-0`), Svelte's `$props.id()` from `S-{id}` (`S-log-2-s1`; hydrating reads the server's), Solid's hydration keys and `createUniqueId()` from `solid-{id}-` (`solid-log-2-0000`; hydrating claims the nodes whose key starts with it). Lit has no ids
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

`useCargo()` is a compile-time function. It throws at runtime if not transformed by the cargo plugin. The `resolveCargo` Vite plugin replaces `useCargo()` calls with data from the `virtual:mariner-cargo` virtual module, and with `null` in an app that has no cargo file (unless its cargo mode is `page`: the page may give it one).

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
  app: string // the app's name, or the adapter's `name` option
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

`app` is [the app's name](../guide/navigators#the-app-s-name), or the adapter's `name` option. `id` is the `id` of the element the app mounts in (an island's), when it has one: the [preview panel](../guide/preview#the-panel) shows each instance's last times by it. `release` is there when the page knows it ([`window.__MARINER__`](#the-release-on-the-page)). A failed mount is not measured (it is a `mariner:error`). Measuring never throws: without `performance.measure` it does nothing. See [Performance Measures](../guide/navigators#performance-measures).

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
