# Rendering in Your Own Server

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

For a server on Node, Bun or Deno that has no package of its own. There is one for [Next.js](./next), [Nuxt](./nuxt) and [Express](./express).

`createMarinerRenderer` is the render service in your server's process, over a built dist dir. Your server renders its page as it always does, then asks for its islands' HTML in one call per page view and puts it in:

```ts
import { createMarinerRenderer } from 'mariner-fe/server'

const renderer = createMarinerRenderer({
  dist: './dist', // where sail build wrote: it reads dist/cdn
  rootBase: 'cdn',
  origin: 'https://cdn.example.com', // where the browser loads the apps from (no path)
})

// Per page view: every island of the page in one call, with the request it answers
const { islands, head, cacheControl, cookies } = await renderer.renderIslands({
  islands: [
    { app: 'catalog', id: 'catalog-1', props: { category: 'compasses' } },
    { app: 'cart', id: 'cart-1' },
  ],
  request: { url: request.url, headers: { cookie: request.headers.get('cookie') ?? undefined } },
  nonce, // the page's CSP nonce, if it has one
})
```

Each island comes back with its `html` (absent when it could not render: the island keeps its fallback and mounts in the browser, `error` says why) and its `attributes` for the island tag: `src`, the module of the release that rendered it, and `ssr` with the HTML:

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

`head` goes before the page's `</head>`: each app's CSS file, its cargo (`runtime` and `inline`), its [Lighthouse state](./ssr-state-and-routes#lighthouse-on-the-server), and what the renders gave for the head. Send the page with `cacheControl` as its `Cache-Control` (`no-store` when an app's cargo or release is the request's, else `no-cache`) and each of `cookies` as a `Set-Cookie`. The page loads `importmap.js` and `mariner-island.js` as any island page does.

## What it does for a page view

- **One release per app**, chosen as `sail serve` chooses it from the headers you forward: an override (`mariner-release`, the `mariner_release` cookie; only with `overrides`, signed only with `overrideSecret`), a canary by the `mariner_seed` cookie (none: it draws one and returns its cookie, `Path=/`), else the live release. The HTML, the code (the island's `src`, pinned to that release's `navigator-[hash].js`) and the cargo are that release's, so a canary's two sides each stay consistent. Without release records (`sail build --no-release`) it renders the live build, and `src` is its `navigator.js`
- **Each app's cargo once**, from the chosen release's `cargo.mjs`, every island of the app rendered with it in one `runRender`; the head embeds it, the browser reads it. An `inline` app's `src` carries `?mariner_cargo=page`, so `sail serve` (or `createMarinerHandler`) answers its module without running the cargo again
- **Several calls for one page view** (a page rendered in parts, a streamed response): give each call the `context` the previous one returned. Its releases, cargo and each app's Lighthouse state are reused (no second run, no other side of a canary), and its head part has only the apps new to the page view (and the state that changed). Calls made in parallel each return a token: give the next call all of them, as an array ([one call per microfrontend](./render-service#one-call-per-microfrontend))
- **A failure stays an island's**: an app it cannot render (not in the dir, no `ssr`, its server module missing) gets an `error` and no attributes; a render that throws, or the page view past its `timeout` (3000 ms by default), leaves the island its fallback, with `src` still pinned and the cargo embedded. Only a bad input rejects the call

## Options and building blocks

The options and types are in the [Server API](/api/server#createmarinerrenderer). For a renderer of your own, `installServerRuntimes`, `runRender`, `renderIsland`, `renderScope` and `setRenderOrigin` are exported too: `runRender({ cargo: { catalog: data } }, () => renderIsland(scope, { index: 0, app: 'catalog', id }, () => navigator.render(props, { id })))` renders an island of an app's server module with a page view's cargo, the step the render service runs once it has chosen the releases and run the cargo (call `installServerRuntimes()` before importing the server modules).

The repository's playground renders its page this way: `pnpm client:ssr` builds its three `ssr` apps, a Vue one with `runtime` cargo, a React one with `inline` cargo and a plain JavaScript one with `runtime` cargo, and serves their page through `createMarinerRenderer`, with a table of what each island did, the module it loads included (`playground/client/ssr/server.mjs`; with `pnpm dev`, the same apps are at `/_preview/tides,logbook,buoy`).

## Good to know

- **One origin per process**: the origin of the apps' assets is set once, so a process has one renderer with one `origin`.
- **The build is on disk**: the renderer reads a dist dir, or `files` with loaders you give it. The [Nitro module](./nitro#server-rendering) bundles the apps' server modules into its server build instead.
- **With `runRender` of your own**, an `inline` app's cargo runs twice: once for the page, once more in `navigator.js`, where the browser ignores it. Add `?mariner_cargo=page` to the island's `src` to avoid that, as the render service does.
