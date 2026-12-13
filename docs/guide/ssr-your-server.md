# Rendering in Your Own Server

Your server makes its page as it always does. Before it sends it, it asks Mariner for the HTML of the apps on it and puts that into the page. Mariner runs inside your server, so there is nothing else to start and no request between two servers.

This page is for a server on Node, Bun or Deno that has no package of its own. [Next.js](./next), [Nuxt](./nuxt) and [Express](./express) have one.

<Diagram label="Way 4: the build makes the apps’ files, your server renders the page with Mariner inside it, and in the browser the apps take the HTML over.">
  <WayStrip :way="4" />
</Diagram>

A whole server with one app on its page:

```js
// server.js: the apps were built with `sail build --all --rootBase cdn`
import http from 'node:http'
import { escapeHtml } from 'mariner-fe/navigator'
import { createMarinerHandler, createMarinerRenderer, toNodeListener } from 'mariner-fe/server'

const build = { dist: 'dist', rootBase: 'cdn' } // where sail build wrote: dist/cdn
const renderer = createMarinerRenderer(build)
const files = toNodeListener(createMarinerHandler(build)) // the apps' code and CSS, for the browser

const server = http.createServer(async (request, response) => {
  if (request.url.startsWith('/cdn/')) return files(request, response)

  // One call per page view, with every app on the page
  const props = { category: 'compasses' }
  const { islands, head, cacheControl, cookies } = await renderer.renderIslands({
    islands: [{ app: 'catalog', id: 'catalog-1', props }],
    request: { url: `https://www.example.com${request.url}`, headers: { cookie: request.headers.cookie } },
  })
  const [catalog] = islands

  const attributes = Object.entries({ ...catalog.attributes, props: JSON.stringify(props) })
    .map(([name, value]) => `${name}="${escapeHtml(value)}"`)
    .join(' ')
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': cacheControl,
    'Set-Cookie': cookies,
  })
  response.end(`<!doctype html>
<html lang="en">
  <head>
    <title>Shop</title>
    ${head}
    <script src="/cdn/importmap.js"></script>
    <script type="module" async src="/cdn/mariner-island.js"></script>
  </head>
  <body>
    <mariner-island id="catalog-1" name="catalog" ${attributes}>${catalog.html ?? 'Loading…'}</mariner-island>
  </body>
</html>`)
})
server.listen(8000)
```

The apps need [`ssr: true`](./ssr-apps) in their config. The tag is the same [island](./islands) as on a page without server rendering, with the app's HTML inside.

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

## What You Give

```ts
const { islands, head, cacheControl, cookies } = await renderer.renderIslands({
  islands: [
    { app: 'catalog', id: 'catalog-1', props: { category: 'compasses' } },
    { app: 'cart', id: 'cart-1' },
  ],
  request: { url: request.url, headers: { cookie: request.headers.get('cookie') ?? undefined } },
  nonce, // the page's CSP nonce, if it has one
})
```

- **`islands`**: every app on the page, in one call. Give each island the `id` it has on the page, because the ids an app makes for its own elements include it.
- **`request`**: the page's full URL and the visitor's headers. Apps with [routes](./ssr-state-and-routes#helm-on-the-server) render the one the URL says, and the cookies decide which [release](./releases) a visitor gets. Pass on the headers your apps read, such as `accept-language`.
- **`nonce`**: the page's [CSP](./csp) nonce, for the tags Mariner adds.

If your server has an app's data already, give it here too: [Cargo From the Backend](./ssr-cargo).

## What You Put in the Page

| You get        | Where it goes                                                                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `head`         | Before the page's `</head>`: each app's CSS file, its data (cargo), its [shared state](./ssr-state-and-routes#lighthouse-on-the-server), and what the apps gave for the head |
| `islands`      | One result per island, in your order: its `html` inside the tag, its `attributes` on it                                                                                      |
| `cacheControl` | The page's `Cache-Control`: `no-store` when an app's data or release is this visitor's, else `no-cache`                                                                      |
| `cookies`      | Each one a `Set-Cookie` header                                                                                                                                               |

A finished island:

```html
<mariner-island
  id="catalog-1"
  name="catalog"
  src="https://cdn.example.com/cdn/catalog/navigator-Hk3xQ9aB.js"
  ssr
  props='{"category":"compasses"}'
>
  …the island's html…
</mariner-island>
```

Its `attributes` are `src`, the code of the release that rendered the HTML, and `ssr`, which tells the browser that the HTML is the app's own. The page loads `importmap.js` and `mariner-island.js` as any page with islands does.

## When the Apps Are on Another Origin

When the browser loads the apps from a CDN, say where. Mariner then writes full URLs:

```ts
const renderer = createMarinerRenderer({
  dist: './dist',
  rootBase: 'cdn',
  origin: 'https://cdn.example.com', // no path
})
```

Without `origin` the URLs are root-relative, for a server that answers `/cdn/` itself, as the one above does.

## When an App Fails

A failure stays an island's. An app that throws, or takes too long, comes back without `html`, and its `error` says why. Put your fallback in the tag, and the app starts in the browser. The other apps are rendered as usual.

The wait is at most 3 seconds (`timeout`, 3000 ms by default). The call itself rejects only for a bad input.

## In Development

The renderer reads a build. While you work on the apps, send the same input to [`sail dev`](./render-service#the-endpoint-in-sail-dev) instead, which renders them from their source and answers with the same result:

```js
const answer = await fetch('http://localhost:3000/cdn/_mariner/render', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(input), // what renderIslands takes
})
const { islands, head, cacheControl, cookies } = await answer.json()
```

The page then loads `importmap.js` and `mariner-island.js` from the dev server.

## Advanced

Every option and type is in the [Server API](/api/server/rendering#createmarinerrenderer).

### One Release per App

Each app's release is chosen once per page view, as `sail serve` chooses it, from the headers you forward:

1. **An override**: the `mariner-release` header or the `mariner_release` cookie. Only with `overrides`, and only signed ones with `overrideSecret`.
2. **A canary**, by the `mariner_seed` cookie. For a visitor without one, Mariner draws a seed and returns its cookie (`Path=/`).
3. **The live release.**

The HTML, the code (the island's `src`, pinned to that release's `navigator-[hash].js`) and the cargo are that release's, so a canary's two sides each stay consistent. Without release records (`sail build --no-release`) it renders the live build, and `src` is its `navigator.js`.

### Each App's Cargo Once

An app's cargo runs once per page view, from the chosen release's `cargo.mjs`, and every island of the app renders with it in one `runRender`. The head embeds it (`runtime` and `inline`), and the browser reads it. An `inline` app's `src` carries `?mariner_cargo=page`, so `sail serve` (or `createMarinerHandler`) answers its module without running the cargo again.

### Several Calls for One Page View

A page rendered in parts, or a streamed response, may take several calls. Give each call the `context` the previous one returned. Its releases, cargo and each app's Lighthouse state are reused: no second run, and no other side of a canary. Its head part has only the apps new to the page view, and the state that changed.

Calls made in parallel each return a token. Give the next call all of them, as an array ([one call per microfrontend](./render-service#one-call-per-microfrontend)).

[Streamed pages](./ssr-streaming) use one call with several answers: `renderIslandsStream`.

### What Fails How

- **An app it cannot render** (not in the dir, no `ssr`, its server module missing) gets an `error` and no attributes.
- **A render that throws**, or a page view past its `timeout`, leaves the island its fallback, with `src` still pinned and the cargo embedded.

### A Renderer of Your Own

The pieces the render service is made of are exported too: `installServerRuntimes`, `runRender`, `renderIsland`, `renderScope` and `setRenderOrigin`. This renders an island of an app's server module with a page view's cargo:

```ts
runRender({ cargo: { catalog: data } }, () =>
  renderIsland(scope, { index: 0, app: 'catalog', id }, () => navigator.render(props, { id })),
)
```

It is the step the render service runs once it has chosen the releases and run the cargo. Call `installServerRuntimes()` before importing the server modules.

With `runRender` of your own, an `inline` app's cargo runs twice: once for the page, once more in `navigator.js`, where the browser ignores it. Add `?mariner_cargo=page` to the island's `src` to avoid that, as the render service does.

### One Origin, One Build

- **One origin per process**: the origin of the apps' assets is set once, so a process has one renderer with one `origin`.
- **The build is on disk**: the renderer reads a dist dir, or `files` with loaders you give it. The [Nitro module](./nitro#server-rendering) bundles the apps' server modules into its server build instead.

For several processes, render threads and health checks, see [Running a Render Server](./ssr-production).

### An Example to Run

The repository's playground renders its page this way. `pnpm client:ssr` builds its three `ssr` apps and serves their page through `createMarinerRenderer`: a Vue app with `runtime` cargo, a React app with `inline` cargo and a plain JavaScript one with `runtime` cargo. A table on the page says what each island did, the module it loads included. The server is `playground/client/ssr/server.mjs`. With `pnpm dev`, the same apps are at `/_preview/tides,logbook,buoy`.
