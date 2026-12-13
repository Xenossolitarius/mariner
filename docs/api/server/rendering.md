# Server API: Rendering

`createMarinerRenderer` gives your server the HTML of the apps on a page. You ask once per page view, then put each app's HTML into its island and a few tags into the `<head>`. Use it in a server that makes its pages in JavaScript: Node, Bun or Deno.

<Diagram label="The renderer runs in your server. It gives each island's HTML and a part for the head. Your server puts them into its page and sends the page with the apps' HTML in it.">
  <Flow>
    <Box kind="mariner" title="renderIslands" note="renders the apps" />
    <Arrow label="HTML per island" />
    <Box title="Your server" note="puts it into its page" />
    <Arrow label="the page" />
    <PageSketch header="html" catalog="html" orders="html" />
  </Flow>
</Diagram>

```ts
import { createMarinerRenderer } from 'mariner-fe/server'

const renderer = createMarinerRenderer({
  dist: './dist', // where sail build wrote: it reads dist/cdn
  rootBase: 'cdn',
  origin: 'https://cdn.example.com', // where the browser loads the apps from (no path)
})

const { islands, head, cacheControl, cookies } = await renderer.renderIslands({
  islands: [{ app: 'catalog', id: 'catalog-1', props: { category: 'compasses' } }],
  request: { url: request.url, headers: { cookie: request.headers.get('cookie') ?? undefined } },
})
```

[Rendering in Your Own Server](../../guide/ssr-your-server) walks through it. [Next.js](../../guide/next), [Nuxt](../../guide/nuxt) and [Express](../../guide/express) have packages that make these calls for you. The apps need [`ssr: true`](../../guide/ssr-apps).

::: warning Experimental
Server rendering is experimental: this API may change in a minor release.
:::

## The Exports

| Export                                                    | What it does                                                                 |
| --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [`createMarinerRenderer`](#createmarinerrenderer)         | Makes the renderer, over a build                                             |
| [`renderer.renderIslands`](#renderislands)                | Renders a page view's islands                                                |
| [`renderer.renderIslandsStream`](#renderislandsstream)    | The same, each app's part as it finishes, for a page sent in parts           |
| [`renderer.matchRoutes`](#matchroutes)                    | Says which apps have a page at a URL                                         |
| [`streamedMarkup`](#streamedmarkup)                       | Writes an app's result on a page streamed in any order                       |
| [`inOrderMarkup`](#inordermarkup)                         | Writes one island of a page streamed in order                                |
| [`embeddedCargo`](#embeddedcargo)                         | Writes an app's cargo as the script its browser code reads                   |
| [`runRender`, `renderIsland`, …](#a-renderer-of-your-own) | The parts under it, for a renderer of your own over the apps' server modules |

## createMarinerRenderer

```ts
function createMarinerRenderer(options?: MarinerRendererOptions): MarinerRenderer

type MarinerRenderer = {
  renderIslands: (input: RenderIslandsInput, options?: RenderCallOptions) => Promise<RenderIslandsResult>
  renderIslandsStream: (
    input: RenderIslandsInput,
    options?: RenderStreamOptions,
  ) => AsyncIterableIterator<RenderStreamPart>
  matchRoutes: (url: string | URL, options?: MatchRoutesOptions) => Promise<MatchedRoutes>
  cacheStats: () => RenderCacheStats | undefined
  close: () => void
}
```

`close()` forgets the server modules it imported and the renders it kept, and stops the threads. `cacheStats()` has the [cache's counts](#the-render-cache).

It reads the build and chooses releases as [`createMarinerHandler`](./#options) does, so most options are the same:

**The build**

| Option          | Default | What it does                                                                                                                                                             |
| --------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dist`          | `dist`  | Where `sail build` wrote. It reads `{dist}/{rootBase}` with `node:fs` and imports each `cargo.mjs` and server module with `import()`, Node's modules loaded on first use |
| `rootBase`      | none    | The URL path the dir is served under (`sail build --rootBase`)                                                                                                           |
| `origin`        | none    | The origin the browser loads the dir from (`https://cdn.example.com`, no path): the islands' `src` and the head's URLs are on it. None: root-relative URLs               |
| `files`         | none    | The dir as [`MarinerFiles`](./#the-files) in place of `dist`. Needs `serverModules`                                                                                      |
| `serverModules` | none    | With `files`: how a server module is imported, a `ServerModuleLoader` (`(file, info) => Promise<ServerModule>`, the file `{app}/server-[hash].mjs`)                      |
| `cargo`         | none    | With `files`: how a `cargo.mjs` is imported, a [`CargoLoader`](./#the-cargo). Without it, `runtime` and `inline` cargo is `null`                                         |
| `releaseTtl`    | `1000`  | How long what it read of the dir is used before it reads it again, in ms                                                                                                 |

**The releases**

| Option           | Default   | What it does                                                                      |
| ---------------- | --------- | --------------------------------------------------------------------------------- |
| `overrides`      | `false`   | The forwarded `mariner-release` header and `mariner_release` cookie pick releases |
| `overrideSecret` | none      | With `overrides`: only values signed with it                                      |
| `canary`         | the dir's | Canaries by app, over the dir's `canary.json`                                     |

**The renders**

| Option       | Default                  | What it does                                                                                                                                       |
| ------------ | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timeout`    | `RENDER_SERVICE_TIMEOUT` | How long a call may take, in ms (3000). The islands not rendered by then keep their fallbacks                                                      |
| `cache`      | 64 MiB                   | The apps' kept renders: `{ maxSize, store, storeTimeout }`, or `false` for none ([the render cache](#the-render-cache))                            |
| `threads`    | none                     | Renders in this many worker threads ([render threads](#render-threads)). Needs `dist`. None: this thread renders                                   |
| `onCargoRun` | none                     | `(app, { data, ms, at, error? }) => void`: called for each cargo run (a `ServiceCargoRun`). Not for an app the call or the context gives its cargo |

`origin` is also the server modules' [render origin](#a-renderer-of-your-own), set before the first import. So a process has one renderer with one `origin`.

## renderIslands

One call per page view, with every island on the page:

```ts
type RenderIslandsInput = {
  islands: RenderIslandInput[]
  request?: RenderRequestInfo
  context?: string | string[]
  seed?: string
  nonce?: string
  base?: string
  cargo?: Record<string, unknown>
  embedded?: string[]
  cache?: boolean
  inOrder?: boolean
}

type RenderIslandInput = { app: string; props?: Record<string, unknown>; id?: string }

type RenderRequestInfo = {
  url?: string
  headers?: Record<string, string | string[] | undefined>
  method?: string
  body?: string | Uint8Array
}
```

| Field             | What it is                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `islands`         | The page's islands: the app, its props, and the island's `id`. Give the `id`: the ids the app makes include it                                                                                   |
| `request.url`     | The page's absolute URL: the apps' routes match it, and it is the renders' `context.request`. With `https`, a cookie is `Secure`                                                                 |
| `request.headers` | The visitor's headers. `cookie` and `mariner-release` choose the releases, `x-forwarded-proto: https` makes a cookie `Secure`, and the apps may read the rest (`accept-language`, `user-agent`…) |
| `request.method`  | `'POST'` when the page answers a form: its React Router route's [action](../../guide/ssr-state-and-routes#forms-and-actions) runs. Anything else is a `GET`                                      |
| `request.body`    | The form as it came, its `content-type` among the headers. Bytes in process only: over HTTP, text                                                                                                |
| `nonce`           | The page's CSP nonce, on the head part's tags                                                                                                                                                    |
| `base`            | The page's Helm base (`'/shop'`). The routes match the URL's path under it. `''` or none: no base                                                                                                |
| `cargo`           | App → its [cargo from your server](#cargo-from-your-server), in place of a run                                                                                                                   |
| `embedded`        | The apps whose cargo script the page has already: their head part leaves it out                                                                                                                  |
| `cache`           | `false`: no kept render is looked up or kept, and the renders see the whole request                                                                                                              |
| `context`, `seed` | For [several calls for one page](#several-calls-for-one-page)                                                                                                                                    |
| `inOrder`         | For a [streamed call](#renderislandsstream) whose page is written in order: an island's HTML may come in parts                                                                                   |

```ts
type RenderIslandsResult = {
  islands: RenderedIsland[] // in the input's order
  head: string
  context: string
  cacheControl: string
  cookies: string[]
}

type RenderedIsland = {
  app: string
  id?: string
  html?: string
  attributes: Record<string, string>
  release?: string
  ms: number
  error?: string
  redirect?: string
  submitted?: true
  cached?: true
  rest?: true
}
```

What to do with the result:

| Field          | What it is                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `head`         | Put it before `</head>`: each app's CSS file, cargo and [state](#the-head-part), then the renders' own head tags. Once per app per page view            |
| `cacheControl` | The page's `Cache-Control`: `no-store` with per-request cargo, a call's cargo, a canary, an override or a loader's data, else `no-cache`                |
| `cookies`      | Each a `Set-Cookie` of the page: the canary seed drawn for this visitor (or the input's, when a canary used it; `Path=/`), and what a form's action set |
| `context`      | For the next call of the same page view                                                                                                                 |

And each of its `islands`:

| Field        | What it is                                                                                                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `html`       | Goes inside the island. Absent: the island keeps its fallback and mounts in the browser                                                                                                      |
| `attributes` | Go on the island's tag: `src`, the module of the release that rendered it, and with `html`, `ssr`                                                                                            |
| `error`      | Why there is no `html`                                                                                                                                                                       |
| `redirect`   | Its render navigated to this URL. There is no `html`, and the app goes there in the browser, or you answer the page with a [redirect](../../guide/ssr-state-and-routes#an-island-s-redirect) |
| `submitted`  | Its router ran an action for the page's form. With `redirect`, answer a `303` there                                                                                                          |
| `release`    | The release that rendered it. Absent without release records                                                                                                                                 |
| `ms`         | How long the render took                                                                                                                                                                     |
| `cached`     | A kept render, replayed. `ms` is the replay's                                                                                                                                                |
| `rest`       | In a streamed call with `inOrder`: more of its HTML follows                                                                                                                                  |

**A failing app never fails the call.** Its island has an `error`. Only a bad input rejects, with a `TypeError`.

```ts
type RenderCallOptions = {
  signal?: AbortSignal // aborts the call's renders: the islands not rendered keep their fallbacks
  timeout?: number // ms, in place of the renderer's for this call
  context?: false // a call no other call of the page view follows: the result's context is '' (no token made)
}
```

### Cargo From Your Server

`cargo` gives an app its data from your server, in place of its `cargo.ts`:

```ts
await renderer.renderIslands({ islands: [{ app: 'account', id: 'account-1' }], cargo: { account: user } })
```

- **Which value**: the call's, else the `context`'s, else a run of the app's cargo. A `page` app given none renders with the context's value, else `null`.
- **Which apps take it**: those in cargo mode `runtime`, `inline` or `page`. The app renders with the value, its head part embeds it (`data-mariner="cargo"`), the `context` carries it and the page is `no-store`.
- **Which refuse it**: an app in mode `build`, or without cargo. Its islands come back with an `error`, no `html`, their `src`, and nothing embedded.
- **What it may hold**: a plain object whose keys are apps' names and whose values JSON gives back as they are. A function, `NaN`, a `Date`, a class instance or a cycle is a `TypeError` naming the app and the path. `undefined` is no value. A key for an app the call has no island of, or cannot render, is ignored.

The whole of it: [Cargo From the Backend](../../guide/ssr-cargo).

## renderIslandsStream

The same call, its parts as they finish, for a [page sent in parts](../../guide/ssr-streaming). Every island needs a unique `id` (a `TypeError`, thrown at once).

```ts
for await (const part of renderer.renderIslandsStream(input, { signal: request.signal })) {
  if (part.type === 'start') response.write(part.head + '</head><body>…') // the early head
  if (part.type === 'app') response.write(part.markup)
}
```

```ts
type RenderStreamPart = RenderStreamStart | RenderStreamApp | RenderStreamRest | RenderStreamEnd
type RenderStreamStart = { type: 'start'; head: string }
type RenderStreamApp = { type: 'app'; app: string; islands: RenderedIsland[]; head: string; markup: string }
type RenderStreamRest = { type: 'rest' } & RenderedRest
type RenderedRest = { app: string; id: string; html: string; last?: true; error?: string }
type RenderStreamEnd = { type: 'end'; context: string; cacheControl: string; cookies: string[] }
```

| Part    | When                                              | What it has                                                                                                                                                                                                                          |
| ------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `start` | First, before any render and any cargo run        | [The early head](../../guide/ssr-streaming#the-early-head): per app, in first-island order, its stylesheet and a `modulepreload` of its island's `src`, with the `nonce`. Nothing for an app it cannot render or the `context` lists |
| `app`   | One per app of the call, in the order they finish | The app's `islands` and `head` as a call for that app alone gives them, without the stylesheets the start part has. `markup` is their [`streamedMarkup`](#streamedmarkup)                                                            |
| `rest`  | With `inOrder`, after its app's part              | [More of an island's HTML](#react-s-html-in-parts)                                                                                                                                                                                   |
| `end`   | Last                                              | What a whole call's result has beside its islands                                                                                                                                                                                    |

- **Write the page's headers first**: they go out with the first part.
- **The renders start** one turn of the event loop after the start part, so what you write for it reaches the socket before any render.
- **The timeout** ends the renders still running. Their apps' parts come then, the islands without HTML.
- **Leaving the loop early** (`break`, `return()`) or aborting `signal` ends the renders. `RenderStreamOptions` is `RenderCallOptions`.
- **A failure of the call itself** is thrown from the iterator.

### React's HTML in Parts

With `inOrder: true` (a page written in order), an app whose navigator gives its HTML in parts sends its shell first. React's server entry does: [React's HTML in parts](../../guide/ssr-streaming#react-s-html-in-parts).

The island comes with `rest: true` and the shell as its `html`. Then come its `rest` parts, in order, after its app's part. Write each `html` right after the island (after its marker), and hold what follows the island until the part with `last: true`. That one has an `error` when a part failed after the shell. The `end` part comes after every rest, and the timeout covers them.

`renderIslands`, a call without `inOrder` and an app with `ssr: { cache }` give the whole HTML.

## streamedMarkup

```ts
import { streamedMarkup, type RenderedApp } from 'mariner-fe/server'

type RenderedApp = { app: string; islands: RenderedIsland[]; head: string }

// One microfrontend's call (its islands with their ids), written as its result on a streamed page
response.write(streamedMarkup({ app: 'catalog', islands: result.islands, head: result.head }))
```

An app's result on a page streamed [in any order](../../guide/ssr-streaming#writing-a-page-in-any-order). It writes `<template data-mariner-result="{app}">` holding the call's `head` and a `<template data-mariner-island="{id}">` per island (its `attributes`, its `html`), then `<mariner-swap hidden></mariner-swap>`. The island runtime swaps it into the islands sent with `stream` ([Islands](../../guide/islands#streamed-results-stream)).

An island without an `id` is left out. The head's tags carry the call's `nonce` already, and the markup adds no script.

## inOrderMarkup

```ts
import { inOrderMarkup, type InOrderIsland } from 'mariner-fe/server'

type InOrderIsland = {
  id: string // the call's island id
  props?: Record<string, unknown> // written as the props attribute
  fallback?: string // the island's content when the result has no HTML
  attributes?: Record<string, string> // more attributes for the tag (loading, class…); the result's win
  head?: boolean // false: leave the app's head part out (it went before its first island)
}

// In order: at the island's place in the page, once its app's part came
response.write(inOrderMarkup(part, { id: 'catalog-1', props: { id: 'compass' }, fallback: 'Loading…', head: first }))
```

One island of an app's result ([`RenderStreamApp`](#renderislandsstream), or `{ app, islands, head }` of a call) in its place on a page streamed [in order](../../guide/ssr-streaming#writing-a-page-in-order). It writes:

1. The app's head part as `<template data-mariner-result="{app}">` and `<mariner-swap>`. Not with `head: false`, or when the head is empty.
2. `<mariner-island id name props …>` with the result's `attributes` (`src`, `ssr`) and its HTML. Without HTML: the `fallback` and no `ssr`, so it mounts.
3. A bare `<mariner-swap hidden></mariner-swap>`. With it the island runtime begins the island before the document ends, and the marker then leaves the page ([Islands](../../guide/islands#streamed-results-stream)).

Every marker is `hidden`, so it takes no place in the page's layout. There is no inline script.

## embeddedCargo

```ts
import { embeddedCargo } from 'mariner-fe/server'

embeddedCargo('account', { name: 'Ada' }, nonce)
// <script type="application/json" data-mariner="cargo" data-app="account" nonce="…">{"name":"Ada"}</script>
```

An app's cargo as the script its browser code reads first. The head part of a call has it already for an app given its cargo. Write it yourself when no call brings it: for a client-only island of a `page` app, or after a call that failed ([Client-only islands and the embedded script](../../guide/ssr-cargo#client-only-islands-and-the-embedded-script)).

Put it in the head, before the app's code loads, and once per app: the browser reads the first. The JSON's `<`, U+2028 and U+2029 are escaped, so the text never ends the script. The app's name and the nonce are HTML-escaped. A value JSON has no text for is `null`.

## matchRoutes

Says which apps have a page at a URL, from the routes each app declares to [Helm](../../guide/helm). It renders nothing, runs no cargo and needs no app with `ssr`. Use it to send a real `404`, and to preload the code of the app that matches ([Asking Which App Has a URL](../../guide/helm#asking-which-app-has-a-url)).

```ts
const mariner = createMarinerRenderer({ dist: 'dist', rootBase: 'cdn' })

const { matches, unread, head, cookies } = await mariner.matchRoutes('/shop/42', {
  request: { headers: req.headers },
})
```

**No app has the URL when `matches` and `unread` are both empty.** The URL is a path (`/shop/42?color=red`) or a whole `http(s)` URL. Only its path is matched. A URL or an option it cannot take rejects with a `TypeError`.

```ts
type MatchRoutesOptions = {
  base?: string // the page base the routes are under (window.__MARINER__.helm.base); default none
  request?: RenderRequestInfo // the visitor's headers: cookie, mariner-release, x-forwarded-proto
  seed?: string // the canary seed drawn for this page view, for a visitor without one (the render call's)
  nonce?: string // the page's CSP nonce, on the head's tags
  origin?: string // where the browser loads the apps from; default the renderer's origin, else root-relative URLs
}

type MatchedRoutes = {
  matches: MatchedRoute[] // the apps with a page there, most specific route first, one route each
  unread: string[] // the apps part of whose routes the build could not read
  head: string // for <head>: the matching apps' stylesheets (those built with ssr) and their modules preloaded
  cookies: string[] // Set-Cookie values for the page's response: the canary seed drawn for this visitor
}

type MatchedRoute = {
  app: string
  name: string | null // the route's name (helm('app:name')); null for a route without one
  pattern: string // '/shop/:id', under the router's own base
  params: Record<string, string | number> // a number for a param typed Number
  release?: string // the release this visitor runs; absent without release records, and in sail dev
  src: string // that release's module, for the island's src
}
```

Over HTTP it is [the route lookup](./endpoints#the-route-lookup).

## Advanced

### Several Calls for One Page

A page may need more than one call: a template that asks for each island where it meets it, a page sent in parts, or [one call per microfrontend](../../guide/render-service#one-call-per-microfrontend) in parallel.

- **`context`** is an opaque token with the page view so far: the releases, the cargo values and each app's Lighthouse state. Give it to the next call. A token the renderer cannot read is ignored, and the call chooses afresh.
- **An array of tokens**, from calls made in parallel, is merged: their releases, cargo and state, the apps they list, and the first one's seed.
- **`seed`** is a canary seed for a visitor who has none, up to 64 of `A-Z a-z 0-9 _ -`. Draw one per page view and send it in every call, so one seed splits every app. It is used only when a canary needs a seed and the request has none (no `mariner_seed` cookie, no seed in the context). Each call whose canary used it returns the same cookie.
- **`head`** is grouped per app, in the order of the apps' first islands. So the heads of one call per app, joined in the page's app order, are the `head` of one call for the page. A later call's head has only what changed.

Everything a call runs is the chosen release's: a release's own `_releases/{app}/{id}/cargo.mjs`, or the live app's `{app}/cargo.mjs`. An `inline` app's `src` carries `?mariner_cargo=page`, so the browser's module comes without a second run of its cargo.

### The Head Part

Beside its stylesheet and its cargo, an app whose islands wrote or read something the page needs gets one state script:

```html
<script type="application/json" data-mariner="lighthouse" data-app="{app}">
  { "state": { "key": "value" }, "seen": [["key", "value"], ["key"]] }
</script>
```

It is the app's [Lighthouse state](../../guide/ssr-state-and-routes#lighthouse-on-the-server), with its Helm data in `seen` (`mariner:helm:data`: [Helm on the server](../../guide/ssr-state-and-routes#helm-on-the-server)). A Vue app's Pinia stores come in a script of their own (`data-mariner="pinia"`: [vue-router and Pinia](../../guide/ssr-state-and-routes#vue-router-and-pinia-on-the-server)).

### The Render Cache

An app built with [`ssr: { cache }`](../../guide/ssr-caching) has its renders kept in this process. Its render sees the request narrowed to what the key holds: the URL's origin (with its path and query when the app has routes) and the headers and cookies its `vary` names. An island whose inputs repeat within `maxAge` is replayed (`cached: true`): the same `html`, `head`, state scripts and `context` as a render. `cache: false` in the input looks nothing up and gives the renders the whole request.

```ts
type RenderCacheOptions = false | { maxSize?: number; store?: CacheStore | string; storeTimeout?: number }

type RenderCacheStats = {
  hits: number // renders replayed
  misses: number // renders made to be kept
  entries: number
  size: number
  maxSize: number
  store?: StoreStats
}

type StoreStats = { hits: number; misses: number; failures: number; skipped: number; writes: number; dropped: number }
```

| Key            | Default             | What it does                                                                                                                                       |
| -------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maxSize`      | `RENDER_CACHE_SIZE` | The cache's size in bytes (64 MiB), from 1024                                                                                                      |
| `store`        | none                | A store shared between processes behind it: an unstorage storage, or a spec (`redis://host:port`, `fs:<dir>`) it makes the store from on first use |
| `storeTimeout` | `STORE_TIMEOUT`     | How long a read of the store may take, in ms (50)                                                                                                  |

`cacheStats()` is `undefined` with `cache: false`.

**With a `store`**, a process that has no render of its own for an island asks the store. It replays a record another process wrote (`cached: true`, the same bytes) and keeps it. Each render is written there too, with the app's `maxAge` as its time to live. A read waits `storeTimeout` at most, a write is never waited for, and five failures in a row leave the store alone for 10 s at a time.

A store (`CacheStore`) is anything with unstorage's `getItem` and `setItem`, and `getItemRaw` and `setItemRaw` when it has them: unstorage 1.17 or 2 (`createStorage({ driver })`), or a Nitro storage mount. See [A store shared between processes](../../guide/ssr-caching#a-store-shared-between-processes).

### Render Threads

With `threads`, the calls render in that many worker threads of the process. A render that outlives the timeout is stopped with its thread, which is replaced. Three things follow:

- It needs `dist`: each thread reads the dir from disk.
- The cache's `maxSize` is shared among the threads.
- `cache.store` must be a spec, since each thread makes its own store. A storage object is refused.

What it costs and when it pays: [Render threads](../../guide/ssr-production#render-threads).

### A Renderer of Your Own

The parts `createMarinerRenderer` is made of, for a renderer over the [`ssr` apps](../../guide/server-rendering)' server modules (`{app}/server-[hash].mjs`):

```ts
import { installServerRuntimes, renderIsland, runRender } from 'mariner-fe/server'

installServerRuntimes() // before the first server module is imported
const { navigator } = await import(serverModule) // the app's server-[hash].mjs

const scope = { cargo: { catalog: data } }
const { html, head } = await runRender(scope, () =>
  renderIsland(scope, { index: 0, app: 'catalog', id: 'catalog-1' }, () =>
    navigator.render(props, { id: 'catalog-1' }),
  ),
)
```

| Export                                       | What it does                                                                                                                                                                                                                            |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `installServerRuntimes()`                    | Gives each app of each page view a Lighthouse graph and a Helm of its own. Call it before the first server module is imported: each module's core keeps the runtime it finds on first use. A second call does nothing                   |
| `runRender(scope, render)`                   | Runs `render`, and everything it awaits, in a page view. `scope` is what the server modules read. Resolves with `render`'s result                                                                                                       |
| `renderIsland(scope, island, render)`        | Inside `runRender`: runs one island's `render`. Its Lighthouse is a copy of its app's state before the renders, so it sees its own writes and never another island's                                                                    |
| `prepareRoutes({ apps, signal?, request? })` | Inside `runRender`, before the islands: Helm's route at the scope's `url` under its `base`, and each app's `defineRoutes` loaders that match. Its options are `PrepareRoutesOptions`                                                    |
| `renderRedirect(app?)`                       | Inside `renderIsland`: where the island's render navigated, else `undefined`                                                                                                                                                            |
| `renderScope()`                              | The scope of the render running now (an island's, inside `renderIsland`), else `undefined`                                                                                                                                              |
| `setRenderOrigin(origin)`                    | The origin the browser loads the apps from (no path): the server modules put their asset URLs on it. Set it before importing them, since a module reads it once. `undefined` clears it                                                  |
| `provideNavigator(app, module)`              | Another app's server module, as a server module's `navigator:{app}` import reads it outside every page view (code at module scope). The last one given wins ([An app importing another](../../guide/ssr-apps#an-app-importing-another)) |

`createMarinerRenderer`, `sail serve --render` and `sail dev` call all of these themselves.

```ts
type RenderScope = {
  cargo?: Record<string, unknown> // app → its cargo: useCargo() in runtime, inline and page mode (null without a value)
  url?: string // the page's absolute URL: Helm's route for every app (none without it)
  base?: string // the page's Helm base
  state?: Record<string, Record<string, unknown>> // app → its own beacons as an earlier call of the page view left them
  sources?: Record<string, string> // app → the URL of the server module rendering it (its __mariner_source__ export)
  pinias?: Record<string, PagePinia[]> // filled while rendering: app → the pinias its islands rendered with
  navigators?: Record<string, object> // app → the server module its navigator:{app} imports read in this page view
}

type PageIsland = { index: number; app?: string; id?: string }
type PagePinia = { index: number; state: () => unknown } // the island's index, its stores' state
```

- **`PageIsland`**: the island's place in the page view (a later island's writes win when they are merged), its app, and its id (the warnings name it).
- **`sources`** matters when one process holds two releases of an app (a canary, an override). Each server module's definitions are kept apart, and a page view replays those of the module it renders the app with. A server module exports its URL as `__mariner_source__`.
- **The state script is not included.** A renderer of your own gets the graphs per page view, not the `data-mariner="lighthouse"` script: that is the render service's. The same for Pinia: a Vue app's `createPinia` in a server build notes each page view's pinia on the scope (`pinias`), whose stores the render service embeds.
- **The globals**: the runtimes are at `globalThis[Symbol.for('mariner.lighthouse')]` and `[Symbol.for('mariner.helm')]`. The scope is an `AsyncLocalStorage` behind `globalThis[Symbol.for('mariner.render')]`, which the server modules read without importing anything. Its type is `RenderGlobal`: `{ protocol: 1, scope?, run?, origin?, navigator? }`, where `navigator(app)` is the module a `navigator:{app}` import reads, the scope's `navigators[app]`, else the last provided.
