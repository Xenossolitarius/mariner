# Svelte Guide

A Svelte app becomes a Mariner app with two small files beside it: a config with its name, and a **navigator**, which says how a page starts the app. Your components stay ordinary Svelte components. It needs Svelte 5 (runes) and Svelte's Vite plugin.

<Diagram label="The app has three files: src/App.svelte is your component, navigator.ts says how a page starts it, and mariner.config.ts has its name. Mariner makes one module of them, and a tag puts the app on a page.">
  <Flow>
    <div class="m-column" style="min-width: 150px">
      <Box kind="help" title="src/App.svelte" note="your component" />
      <Box kind="file" title="navigator.ts" note="how a page starts it" />
      <Box kind="file" title="mariner.config.ts" note="its name and plugins" />
    </div>
    <Arrow />
    <Box kind="mariner" title="One module" note="navigator.js" />
    <Arrow label="one tag" />
    <PageSketch><Box kind="help" title="my-svelte-app" note="Svelte" /></PageSketch>
  </Flow>
</Diagram>

## What You Need

Svelte 5.20 or newer, and its Vite plugin:

::: code-group

```bash [pnpm]
pnpm add svelte
pnpm add -D mariner-fe vite @sveltejs/vite-plugin-svelte
```

```bash [npm]
npm install svelte
npm install -D mariner-fe vite @sveltejs/vite-plugin-svelte
```

:::

Or let `sail create my-svelte-app --framework svelte` write the whole app, with the files below.

## The Smallest App

A component:

```svelte
<!-- src/App.svelte -->
<script lang="ts">
  let { title = 'my-app' }: { title?: string } = $props()
  let count = $state(0)
</script>

<section class="my-app">
  <h1>{title}</h1>
  <button type="button" onclick={() => count++}>count is {count}</button>
</section>
```

The navigator, which hands it to Mariner:

```ts
// navigator.ts
import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'
import App from './src/App.svelte'

export const navigator = createSvelteNavigator(App)
```

And the config, with the app's name and its Vite plugins:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineMarinerConfig({
  mariner: 'my-svelte-app',
  plugins: [svelte()],
})
```

Start it with `sail dev` and open `http://localhost:3000/_preview/my-svelte-app`: the app alone, with a panel to change its props. On a page of your own, an [island](./islands) tag puts it there:

```html
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="my-svelte-app" props='{"title":"Hello"}'>Loading…</mariner-island>
```

## Props and Updates

What the page gives the app arrives through `$props()`. A tag has the props in its `props`, as JSON. A script passes them to `mount`:

```js
import { navigator } from 'http://localhost:3000/my-svelte-app/navigator.js'

const app = navigator.mount('#my-svelte-app', { title: 'Hello' })

app.update({ title: 'Hello again' }) // new title, same count
app.unmount() // the app is removed
```

`update` replaces the props as a whole (one you leave out is gone), and the component keeps its state. Changing the tag's `props` does the same.

Other apps get the props' types from your `$props()` annotation. [More on their types](#props-types).

## Contexts

Give the app a Svelte context with the `context` option. Every instance starts with it, and your components read it with `getContext(key)`:

```ts
createSvelteNavigator(App, { context: new Map([['theme', 'dark']]) })
```

## Styles

Use `<style>` in a component or an imported CSS file, as in any Svelte app. A build puts the CSS into the app's JavaScript, which adds it to the page, so there is no stylesheet to link.

## Data From the Server

Data the app needs on every page comes from its **cargo**: a function in `cargo.ts` that runs on the server. It can call an API or read a database, and its secrets stay there.

```ts
// cargo.ts, beside navigator.ts
export const cargo = async () => ({
  greeting: 'Hello from the server',
})
```

```svelte
<script lang="ts">
  import { useCargo } from 'mariner-fe/navigator'

  // null when the function failed
  const cargo = useCargo<{ greeting: string } | null>()
</script>

{#if cargo}
  <p>{cargo.greeting}</p>
{/if}
```

The function runs on each page load in `sail dev`, and once in `sail build` unless you pick another [cargo mode](./cargo#cargo-modes). Every instance of the app gets the same data. What differs from one place to the next is a [prop](#props-and-updates). See [Cargo](./cargo).

## Shared State and Links {#lighthouse-and-helm}

Apps on one page often need the same cart, or a link to each other's pages. [Lighthouse](./lighthouse) holds the state they share, and [Helm](./helm) is the page's router.

```svelte
<script lang="ts">
  import { useLighthouse } from 'mariner-fe/lighthouse/svelte'
  import { HelmLink } from 'mariner-fe/helm/svelte'

  const count = useLighthouse('cart', (items) => items.length)
</script>

<HelmLink to="orders:cart">{count.current} in the cart</HelmLink>
```

`cart` is a piece of shared state (a **beacon**) and `orders:cart` is a page of the app `orders`. Each is defined by the app that owns it, and this app imports neither.

Call the functions in the component's `<script>`. What they return has a `current`, which Svelte follows wherever you read it: in markup, in `$derived`, in `$effect`.

| Function                             | What it does                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------ |
| `useLighthouse(key, select?)`        | The value, or what `select` takes from it, as `.current`                             |
| `useLighthousePending(key)`          | Whether one of its [tasks](./lighthouse#tasks-actions-that-wait) runs, as `.current` |
| `useLighthouseEvent(name, listener)` | Calls `listener` for each [event](./lighthouse#events) of that name                  |
| `useHelm(route, select?)`            | The page's route, when it is this one: its params and data, as `.current`            |
| `useHelmNavigate()`                  | Gives you `navigate`, to go to a page from code                                      |
| `useLeaveGuard(guard)`               | Asks before the visitor leaves the app's page                                        |
| `<HelmLink to params>`               | A link to a route of any app                                                         |

The first three are in `mariner-fe/lighthouse/svelte`, the others in `mariner-fe/helm/svelte`. To change shared state, call one of its actions: `lighthouse('cart').clear()`, with `lighthouse` from `mariner-fe/lighthouse`.

### Imports From Other Apps

An app can also use another app's code, such as a helper it exports from its `navigator.ts`:

```ts
import { someUtil } from 'navigator:shared'
```

This works in `sail dev` and in builds. See [Imports Between Apps](./virtual-modules).

## Islands Inside the App

`MarinerIsland` shows another app among your own elements. The other app loads and runs on its own, and follows the `props` you give it:

```svelte
<script lang="ts">
  import { MarinerIsland } from 'mariner-fe/navigator/svelte'
</script>

<MarinerIsland name="cart" props={{ currency: 'EUR' }} fallback="Loading the cart…" class="cart" />
```

It runs in the browser only: the server sends the fallback. All its props: [Islands Inside an App](./islands#islands-inside-an-app).

## Server Rendering

A server can send the app's HTML with the page, so visitors see it before its code has loaded. This is experimental: it may change in a minor release.

```ts
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-svelte-app',
  ssr: true,
  plugins: [svelte()],
})
```

`navigator.ts` stays as it is. Read the cargo inside a component, and keep `window` and `document` out of what renders. [Preparing an App](./ssr-apps) has the details, and [Server Rendering](./server-rendering) shows the servers that can render it.

## Hot Updates {#hmr}

An edited component is made again in place, with no page load, through Svelte's Vite plugin. Its props stay and its own `$state` starts over: that is how Svelte 5's hot updates work, while React's and Preact's keep the state. Your page needs no extra script, and several Svelte apps on one page update independently. An edit to `navigator.ts` or `cargo.ts` loads the page again.

## Advanced

### Instances and Mount Targets

Each `mount` mounts the component on its target with Svelte's `mount`, so a page can mount the app several times, each instance with its own state. The adapter runs Svelte's effects at once (`flushSync`): the app is on the page when `mount` returns. `unmount` removes the app and leaves the target empty.

The target is a CSS selector or an element. A string is always a selector: `navigator.mount('my-svelte-app')` looks for an `<my-svelte-app>` element, not for `id="my-svelte-app"`. When nothing matches, `mount` throws `mariner: no element matches the mount target "my-svelte-app"`.

### Props Types

The navigator's props are the component's (`Navigator<{ title?: string }>` here). Give them yourself with `createSvelteNavigator<{ title?: string }>(App)`.

Other apps get them in `.mariner/mariner.d.ts`: [type generation](./type-generation) reads each `.svelte` file's `$props()` annotation with your app's `svelte/compiler`.

| The component has         | Its props' type         |
| ------------------------- | ----------------------- |
| `$props()` with a type    | That type               |
| `$props()` with no type   | `Record<string, any>`   |
| No `$props()`             | `Record<string, never>` |
| Generics (`generics="…"`) | `Record<string, any>`   |

### Type Checking

TypeScript checks `navigator.ts` and your `.ts` files (`sail create` writes a `typecheck` script with `tsc --noEmit`), not the inside of `.svelte` files. `svelte-check` does that, and it supports TypeScript 5 and 6, while Mariner's workspace runs TypeScript 7. With TypeScript 5 or 6 in your app, add `svelte-check`.

### The Adapter's Options

- `context`: a `Map` of [contexts](#contexts) every instance starts with.
- `name`: another name in errors, measures and the [Lighthouse](./lighthouse) and [Helm](./helm) functions than [the app's own](./navigators#the-app-s-name), which the build gives.

### Why the Plugin Is Required

Part of the adapter is Svelte source, which your app's Svelte compiles with your own components: Mariner's root component (an error boundary around your app), `MarinerIsland` and `HelmLink` ship as `.svelte` files.

### Errors

The adapter renders the component inside an error boundary of its own (`<svelte:boundary>`). A render, effect or lifecycle error unmounts the app, puts back what the target held before `mount`, and dispatches a `mariner:error` event on the target. Its phase is `mount` for the first render and `render` after it. A boundary of your own inside the app still catches first. See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

### Sharing Svelte

Leave Svelte out of [`shared`](./shared-dependencies): each app bundles the Svelte it was compiled with. Compiled components call Svelte's internal modules (`svelte/internal/client`), which change between minor versions, so an app must run the Svelte that compiled it. Mariner shares one build per major version, which would break that. `sail create` does not offer to share it.

`svelte` is an optional peer dependency of `mariner-fe`: only an app that imports `mariner-fe/navigator/svelte` needs it.

### Subscriptions and Checks

A `useLighthouse` or `useHelm` subscription lasts while something reads its `current`. The functions take the app's name from the adapter.

The build records which beacons an app reads and defines from its compiled components, as for any app ([`sail check`](./check)). Helm's route checks read the routes and the links in your components' `<script>` blocks (`useHelm('orders:order')`, a handle's `href`). They do not read the `HelmLink` tags of the markup, so `sail check` does not check those.

### Rendering and Hydrating

A server build uses `mariner-fe/navigator/svelte/server` in place of the browser entry: the same `createSvelteNavigator`, with `render`. It renders with `render` from `svelte/server`, with the server build of your components and of Svelte. A component's scoped styles go into the app's CSS file, which the page links. `sail doctor` fails an `ssr` app on a Svelte older than 5.20.

In the browser, Svelte's `hydrate` takes over the server's HTML:

- **Ids.** `$props.id()` counts from `S-{id}`, with the island's `id`, on the server and in the browser (`S-shop-1-s1`). Two islands of the app give different ids, and each hydrates with its own.
- **HTML that does not match.** When the HTML has other elements than the component renders, Svelte throws it away and the app is mounted again in its place. You get a `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'`, and the app runs on. Svelte corrects some differences without a word, such as other text, or another `{#if}` branch than the server rendered.
