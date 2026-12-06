# Islands

`<mariner-island>` is a custom element that mounts a microfrontend where the tag is. A server-rendered page, a CMS block or a static HTML file adds an app with one tag, and the page needs no module script of its own:

```html
<script type="module" src="https://mfe.example.com/mariner-island.js"></script>

<mariner-island name="app1" props='{"title":"Hello"}'>
  <p>Loading app1…</p>
</mariner-island>
```

The island imports `https://mfe.example.com/app1/navigator.js`, calls its [navigator's](./navigators) `mount` with itself as the target and the props, and keeps the handle: it updates the app when its props change and unmounts it when the element is removed. Its children are the fallback, shown until the app replaces them.

## The Runtime

`mariner-island.js` defines the element. It is one module script with no imports (about 10 kB, 3 kB gzipped), served next to the apps:

| Command                 | Where                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `sail dev`              | `http://localhost:3000/mariner-island.js` (`/{rootBase}/mariner-island.js`)                                       |
| `sail build`            | `dist/{rootBase}/mariner-island.js`, in a linked build and with `--import-map` alike                              |
| `sail serve`            | Served from the dist dir with `Cache-Control: no-cache`: its URL stays the same from build to build               |
| `sail link`, `sail map` | A merged dist dir keeps the `mariner-island.js` it has; when none of the merged builds brought one, they write it |

The [dev index page](./dev-server#dev-index-page) (`http://localhost:3000/`) shows the runtime's script tag and an island tag for every app, and links each app's [preview page](./preview), where it runs as an island. No app can take the runtime's URL: app names contain no dots.

Load it with a module script from where the apps are served: the `name` of an island resolves next to the runtime.

## Attributes

| Attribute | Meaning                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`    | The app: its navigator is `{base}/{name}/navigator.js`, `base` being the directory of the runtime's URL                                       |
| `src`     | A navigator URL instead of `name` (resolved against the page), for a navigator served elsewhere. When both are given, `src` is the one loaded |
| `props`   | The app's props as a JSON object. Missing or blank: `{}`                                                                                      |
| `loading` | When the app loads: `eager` (the default), `visible` or `idle`. See [Loading](#loading)                                                       |
| `timeout` | Gives up on a navigator module that has not loaded after so many milliseconds (`timeout="8000"`): an `import` error, the fallback stays       |

How `name` resolves:

| Runtime                                         | `<mariner-island name="app1">` loads            |
| ----------------------------------------------- | ----------------------------------------------- |
| `http://localhost:3000/mariner-island.js`       | `http://localhost:3000/app1/navigator.js`       |
| `https://cdn.example.com/mfe/mariner-island.js` | `https://cdn.example.com/mfe/app1/navigator.js` |

So a build with `--rootBase mfe` serves the runtime at `/mfe/mariner-island.js`, and its islands find the apps under `/mfe/`.

## Props

The `props` attribute is JSON. The `props` property takes any object, values JSON cannot hold (functions, dates, class instances) included:

```html
<mariner-island id="cart" name="cart" props='{"currency":"EUR"}'></mariner-island>

<script type="module">
  const island = document.querySelector('#cart')
  island.props = { currency: 'EUR', onCheckout: () => location.assign('/checkout') }
</script>
```

The property can be set before the element is defined (before the runtime has loaded): the island takes it when it starts. Assign a new object to change the props; changing a key of the object `props` returns does not reach the app.

A change to the attribute or the property calls the app's `update` with the new props: the app keeps its state, and the new props replace the old ones as a whole. The attribute and the property are one value: whichever was set last is what the app has.

In a server template, the JSON goes into an attribute: escape it for HTML (`'` as `&#39;` in a single-quoted attribute, `"` as `&quot;` in a double-quoted one), as most template engines do when they print into an attribute.

A `props` attribute that is not a JSON object is an error (`props` phase): nothing mounts until the props are valid, and a mounted app keeps the props it has.

## Loading

| `loading`         | The app loads                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| `eager` (default) | At once                                                                                               |
| `visible`         | Once the island scrolls into view (an `IntersectionObserver`; at once where there is none)            |
| `idle`            | When the page is idle (`requestIdleCallback`, at most 2 s later; a short timeout where there is none) |

`loading` is read when the island starts loading. With `visible`, the island needs a box of its own for the observer to see: do not style it `display: contents`.

When the runtime is defined while the page is still being parsed, an island waits for `DOMContentLoaded` before it starts, so its fallback children are all there.

## Fallback

The island's children are its fallback: server-rendered content, a skeleton, a "Loading…" line. They show until the app mounts into the island and replaces them. When anything fails, they stay (after a failed `mount`, they are put back), so a page without the app still shows something useful. An island with no children is fine too.

That holds for the app's own failures too. An app made with the [adapters](./navigators#errors-and-fallbacks) whose first render (or `setup`) throws is unmounted and the island's children are put back, and so is a React app whose render throws later: the rest of the page goes on.

## Instances

Each island is one instance of its app, with its own state: two `<mariner-island name="app1">` on a page are two mounts of app1's navigator. However many islands name it, a navigator module is imported once per URL. A failed import is tried again by the next island that needs it.

What the app's module holds is shared by its islands: module-level state, a Pinia store from `navigator:shared`, and the [cargo](./cargo) data.

## Updates, Remounts and Removal

| What happens                            | The island                                                                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `props` changes (attribute or property) | Calls the app's `update`: same instance, state kept                                                                              |
| `name` or `src` changes                 | Unmounts the app, shows the fallback again and mounts the other app                                                              |
| The element is removed                  | Unmounts the app. The unmount waits a microtask: moving the element within one task, or with `moveBefore()`, does not remount it |
| A removed element is put back later     | Mounts a fresh instance; the fallback shows again meanwhile                                                                      |

```js
const island = document.querySelector('mariner-island[name="app1"]')

island.setAttribute('props', JSON.stringify({ title: 'Renamed' })) // update, state kept
document.querySelector('#sidebar').append(island) // a move: nothing remounts
island.remove() // unmounts app1
```

## Events and Errors

Both events bubble, so a listener on `document` sees every island:

| Event                  | `detail`                                | When                                                            |
| ---------------------- | --------------------------------------- | --------------------------------------------------------------- |
| `mariner-island:mount` | `{ name, src, release? }`               | The app's first render is on the page (each time it mounts one) |
| `mariner-island:error` | `{ name, src, phase, error, release? }` | Anything failed                                                 |

`name` is the island's `name` attribute and `src` the navigator URL it loads. `release` is the [release](./releases) the page's `importmap.js` says the app runs, when it says one (a build's map does; `sail dev`'s has none).

| `phase`     | What failed                                                                |
| ----------- | -------------------------------------------------------------------------- |
| `props`     | The `props` attribute is not a JSON object                                 |
| `src`       | The island has neither `name` nor `src`                                    |
| `import`    | The navigator module did not load (a 404, a network error, a syntax error) |
| `navigator` | The module exports no `navigator` with a `mount` function                  |
| `mount`     | The navigator's `mount` threw, or the app's first render failed            |
| `render`    | The app failed later: a render, a lifecycle hook, a Vue watcher or handler |
| `update`    | The app's `update` threw                                                   |
| `unmount`   | The app's `unmount` threw                                                  |

On an error the fallback stays, the event is dispatched, and the console says what failed: `[mariner-island] app1: import failed` with the error. An `import` error after a `timeout` is a `TimeoutError` (`https://mfe.example.com/app1/navigator.js did not load within 8000 ms`).

`mount` and `render` come from the [adapters](./navigators#errors-and-fallbacks) too: they report an app's own failure as `mariner:error` on the element they mount into, and the island passes it on as `mariner-island:error` with the same phase. An app whose first render fails never dispatches `mariner-island:mount`, whatever its framework: a Vue app's first render runs inside `mount`, and React's comes after `mount` returns, so the island waits for it (the handle's [`ready`](./navigators#when-the-first-render-is-on-the-page)) before it says the app mounted. When it fails, the fallback shows again and the island dispatches `mariner-island:error` (`mount`).

```js
document.addEventListener('mariner-island:mount', (event) => console.log('mounted', event.detail.name))
document.addEventListener('mariner-island:error', (event) => console.error('island failed', event.detail))
```

## From JavaScript: `mountIsland`

`mountIsland(target, options)` mounts an app as an island would, from a script, and never throws: it puts a `<mariner-island>` into `target` (a selector or an element) and returns at once.

```ts
import { mountIsland } from 'mariner-fe/island'

const cart = mountIsland('#cart', {
  name: 'cart',
  props: { currency: 'EUR' },
  fallback: 'The cart is not available right now',
  timeout: 8000,
})

const result = await cart.ready
if (!result.mounted) console.warn(`cart failed (${result.phase})`, result.error)

cart.update({ currency: 'USD' })
cart.unmount() // removes the island, puts back what #cart held
```

| Option     | Meaning                                                                                        |
| ---------- | ---------------------------------------------------------------------------------------------- |
| `name`     | The app, as the attribute                                                                      |
| `src`      | A navigator URL, as the attribute                                                              |
| `props`    | The props (any object: they go to the `props` property)                                        |
| `fallback` | Text or a node, shown until the app mounts and after it fails. Without it, what `target` holds |
| `loading`  | `eager`, `visible` or `idle`, as the attribute                                                 |
| `timeout`  | Milliseconds, as the attribute                                                                 |

It returns `{ element, ready, update, unmount }`. `ready` settles with the island's first `mariner-island:mount` (`{ mounted: true }`) or `mariner-island:error` (`{ mounted: false, phase, error }`) and never rejects; a target that matches nothing gives `phase: 'target'` and `element: null`. For a React app too, `ready` waits for the first render: `{ mounted: true }` means it is on the page, and a first render that fails gives `{ mounted: false, phase: 'mount' }`. The events bubble from the island as for any other.

## Performance

Each island measures how long its navigator module took to load: `mariner:{name}:import` (`performance.measure`, with `{ app, src }` as its detail, and `release` when the page's map names one), shown under Timings in the browser's Performance panel. The adapters measure the mounts, updates and unmounts. See [Performance Measures](./navigators#performance-measures). In development, the [dev overlay](./dev-server#the-dev-overlay) lists them per app on any page.

## Typed Islands

[`sail generate`](./type-generation) adds a global `MarinerIslands` interface to `.mariner/mariner.d.ts`, with the props of every TypeScript app that exports a navigator:

```ts
interface MarinerIslands {
  app1: import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:app1').navigator>
  app3: import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:app3').navigator>
}
```

The element's types come with `mariner-fe/island`: a TypeScript file that imports it, or only its types, sees them. `document.querySelector('mariner-island')` and `document.createElement('mariner-island')` give a `MarinerIslandElement`, the events are typed, and `MarinerIslandElement<'app1'>` types `props` from the map:

```ts
import type { MarinerIslandElement } from 'mariner-fe/island'

const island = document.querySelector<MarinerIslandElement<'app1'>>('mariner-island[name="app1"]')
if (island) island.props = { title: 'Hello' } // { title?: string }

document.addEventListener('mariner-island:error', (event) => {
  console.warn(event.detail.phase) // 'props' | 'src' | 'import' | …
})
```

A name the map does not have, or a plain `MarinerIslandElement`, takes any object.

## From a Bundler

An app or a host page built with a bundler can define the element itself:

```ts
import { setIslandBase } from 'mariner-fe/island'

// Names resolve to https://cdn.example.com/mfe/{name}/navigator.js
setIslandBase('https://cdn.example.com/mfe/')
```

Importing `mariner-fe/island` defines `<mariner-island>` (unless it is defined already; outside a browser it does nothing). The module is then served from the bundle, so the directory of its URL is not where the apps are: call `setIslandBase()` with the Mariner server's URL before the islands start loading, or give each island a `src`. `islandBase()` returns the URL in use.

The island imports navigators with a dynamic `import()` of a URL, marked `/* @vite-ignore */`: Vite leaves it alone, and the browser loads the navigator. webpack would try to bundle it: with webpack, load `mariner-island.js` by URL instead, or configure webpack to leave that `import()` alone.

## Cross-Origin

A page on another origin loads the runtime by its full URL, and its islands resolve next to it:

```html
<!-- on https://shop.example.com -->
<script type="module" src="https://mfe.example.com/mariner-island.js"></script>
<mariner-island name="app1"></mariner-island>
```

Module scripts from another origin need CORS headers: `sail dev` and `sail serve` send them on every response. Another server or CDN serving the dist dir must send them too (`Access-Control-Allow-Origin`).

## React Apps in Development

In `sail dev`, a React app built with `@vitejs/plugin-react` needs React Fast Refresh's preamble on the page before it loads, as it does for a plain `mount`. The dev server's [`importmap.js`](./dev-server#the-dev-import-map) adds it (for every React app running, each refreshing in place); load it first, with a classic script:

```html
<script src="http://localhost:3000/importmap.js"></script>
<script type="module" src="http://localhost:3000/mariner-island.js"></script>
```

The same two tags work against an [`--import-map`](./import-maps) build (`/importmap.js` is its map there). A build needs no preamble: against a linked build, the runtime's tag alone.

To see an app as an island without writing a page, open its [preview page](./preview): `http://localhost:3000/_preview/app1`.

## Navigators of Contract v1

A navigator whose `mount` returns nothing (one written by hand for contract v1) still mounts in an island, with one console warning per navigator URL. Such an island cannot update or unmount its app: props changes and removal leave the app as it is. Rebuild the app with the current adapters, or return `{ update, unmount }` from `mount`: see [Migrating from 1.x/2.x](./navigators#migrating-from-1-x-2-x-contract-v1).

## Styling

The app renders into the island itself, in the light DOM (no shadow root): the app's own CSS applies, and so does the page's. A custom element is inline by default; for an app, a block is usually what you want:

```css
mariner-island {
  display: block;
}
```

Do not use `display: contents` on an island with `loading="visible"`: it has no box, so it never scrolls into view.

An app's global CSS reaches the whole page once the app mounts. The Vite templates' `style.css`, for one, makes the `body` a centering flex row (`body { display: flex; place-items: center }`), which puts the islands side by side and can bring a `loading="visible"` island into view at once. Keep such rules out of an app meant for islands, or give the page's content a block container of its own (`<main style="width: 100%">`), as the playground's `client/index/islands.html` does.
