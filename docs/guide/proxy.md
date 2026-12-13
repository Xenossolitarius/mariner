# Mariner in Front of the Site

Mariner can stand in front of your site and render the apps on its pages as they pass. Visitors reach Mariner first. It sends each request on to your site, and puts the apps' HTML into the pages that come back. Your site writes plain island tags. It needs no package, no secret and no calls.

<Diagram label="Way 6: the build makes the apps’ files. Your site answers with its page, Mariner in front of it renders the apps on that page as it passes, and in the browser the apps take the HTML over.">
  <WayStrip :way="6" />
</Diagram>

Build the apps, then start Mariner with your site's address:

```bash
sail build --all --rootBase mfe
sail serve --rootBase mfe --proxy http://localhost:8000   # your site
```

Your site's pages have an island with `ssr` where an app goes, and Mariner's runtime once:

```html
<script type="module" async src="/mfe/mariner-island.js"></script>

<mariner-island name="catalog" ssr props='{"category":"compasses"}'>
  <p>Loading the catalog…</p>
</mariner-island>
```

Open Mariner's address (`http://localhost:3000`) instead of your site's: the catalog's HTML is in the page. The catalog itself needs [`ssr: true`](./ssr-apps) in its config.

Everything under `/mfe/` is Mariner's: the apps' code, their data and the runtime, as [`sail serve`](./serve-mode) answers them. Every other path is your site's. That is why the proxy needs a `--rootBase`: the two never share a path.

::: warning Experimental
The proxy is part of [server rendering](./server-rendering), which is experimental: what is here may change in a minor release.
:::

## What the Site Writes

The islands are the tags of the [Islands guide](./islands), with `ssr` and a fallback inside. Mariner fills the ones that have `ssr`, and leaves every other island to the browser. It never renders the whole document: the page stays your site's.

- **Data for an app.** To give an app [its cargo](./ssr-cargo), write it into the page's head, and Mariner renders the app with it:

  ```html
  <script type="application/json" data-mariner="cargo" data-app="orders">
    { "customer": "Ada", "open": 2 }
  </script>
  ```

- **A CSP nonce.** Mariner reads it from the page's `Content-Security-Policy` header, and puts it on what it adds.
- **Apps with routes.** When the apps' routes start below a path, such as `/shop`, say so with `--proxy-base /shop`. The browser needs the same base: `window.__MARINER__.helm.base` ([Helm](./helm)).

Which islands are left alone, and where the props may be: [How an Island Is Read](#how-an-island-is-read).

## What Passes Through

Mariner only touches a page that has an `ssr` island. It reads a `200` answer to a `GET` that is HTML in UTF-8. Everything else goes through as it came: JSON, files, a `404` page, a form's answer, a redirect. A page without an `ssr` island goes out byte for byte as your site sent it.

Your site sees the request as the browser sent it, with the usual headers of a proxy: `X-Forwarded-Host`, `X-Forwarded-Proto` and `X-Forwarded-For`. It also gets `Mariner-Proxy: 1`, by which a [backend's package](./backends#behind-mariner-s-proxy) knows that Mariner renders the page and it must not. All of them: [The Headers Your Site Gets](#the-headers-your-site-gets).

## When Something Fails

- **An app fails to render**, or takes too long: its island keeps its fallback, and the app starts in the browser. The rest of the page is rendered. `--render-timeout` is how long a page's renders may take (3 seconds by default).
- **The site does not answer**: the visitor gets a `502`.
- **Mariner is down**: so is your site, since every request passes through it. When [your backend calls Mariner](./backends) instead, it is not.

## Whole, or in Parts

By default Mariner reads the page whole, renders its apps and sends it. So the page waits for its slowest app. It can also send the page as it comes, in one of two orders:

```bash
sail serve --rootBase mfe --proxy http://localhost:8000 --proxy-mode in-order
```

- **`buffered`** (the default): the page goes out whole, and a cache may keep it.
- **`in-order`**: the page comes top to bottom. What follows a slow app waits for it.
- **`any-order`**: the whole page comes at once, and each app's HTML follows when it is ready.

A single page can choose for itself, with a response header of your site: `Mariner-Stream: in-order`. [Streamed Pages](./ssr-streaming) shows the two orders and when to use which. How each page is made: [buffered](#buffered-pages), [in order](#pages-streamed-in-order), [in any order](#pages-streamed-in-any-order).

## In Development: `sail dev --proxy`

`sail dev` stands in front of the site the same way, and renders the apps from their source:

```bash
sail dev --rootBase mfe --proxy http://localhost:8000
```

Open the dev server's URL. Every path outside `/mfe/` is the site's, and an edit of a component shows in place on the site's page. Load `/mfe/importmap.js` first on the page, then `/mfe/mariner-island.js`, both without an origin.

What differs from `sail serve --proxy`: [In Front of the Site in Development](#in-front-of-the-site-in-development).

## Options

Flags of `sail serve`. `sail dev` takes them too, except `--proxy-cache` and `--render-timeout`:

| Flag                    | Variable              | Default    | What it does                                                                                                                       |
| ----------------------- | --------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `--proxy <origin>`      | `SAIL_PROXY`          | off        | The site's origin (`http://localhost:8000`: no path), or [`unix:<path>`](#a-site-on-a-unix-socket). Needs `--rootBase`             |
| `--proxy-mode <mode>`   | `SAIL_PROXY_MODE`     | `buffered` | A page's mode when its `Mariner-Stream` header says nothing: `buffered`, `in-order` or `any-order`                                 |
| `--proxy-base <path>`   | `SAIL_PROXY_BASE`     | none       | The pages' Helm base when their `Mariner-Base` header says nothing                                                                 |
| `--island-redirects`    |                       | off        | A buffered page whose island redirects while it renders is a `302` there, when its `Mariner-Island-Redirects` header says nothing  |
| `--island-actions`      |                       | off        | A [form](#forms) an app rendered runs its route's action on the server, unless the page's `Mariner-Island-Actions` header says `0` |
| `--proxy-cache <size>`  | `SAIL_PROXY_CACHE`    | `64m`      | `sail serve` only: [whole pages kept](#whole-pages-kept) in each process, a size or `off`                                          |
| `--render-timeout <ms>` | `SAIL_RENDER_TIMEOUT` | `3000`     | How long a page's renders may take; past it, the islands not rendered mount in the browser                                         |

Four response headers of your site say the same for one page. Mariner reads them and removes them:

| Header                     | Value                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Mariner-Stream`           | `buffered`, `in-order` or `any-order` (`false` is `buffered`, `true` `any-order`). Another value is ignored with a warning. None: `--proxy-mode`        |
| `Mariner-Base`             | The page's [Helm base](./helm) (`/shop`; empty: none): the apps' routes match the page URL's path under it. None: `--proxy-base`                        |
| `Mariner-Island-Redirects` | `1` (`true`): an island that redirects while it renders [redirects the page](#buffered-pages); `0` (`false`): not this page. None: `--island-redirects` |
| `Mariner-Island-Actions`   | `0` (`false`): a form posted to this page is the site's own, no app's [action](#forms) runs. None: `--island-actions`                                   |

## In Production

One process renders on one core, so start one per core:

```bash
sail serve --rootBase mfe --proxy http://localhost:8000 --workers auto
```

Point a load balancer's probes at Mariner's own URLs, `/mfe/_mariner/health` and `/mfe/_mariner/ready`, never at a page of your site. [Running a Render Server](./ssr-production) has the Kubernetes example, and [Workers, Health and Readiness](#workers-health-and-readiness) what is particular to the proxy.

## Advanced

### The Headers Your Site Gets

Mariner forwards a request with its method, its body (streamed) and its headers, without `Host` and the ones that belong to one connection (`Connection`, `Keep-Alive`, `Transfer-Encoding`, …). It adds:

| Header                                  | Value                                                                                    |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| `X-Forwarded-Host`, `X-Forwarded-Proto` | The host and scheme the browser asked for, unless something in front of Mariner set them |
| `X-Forwarded-For`                       | The client's address, after the list it came with                                        |
| `Accept-Encoding: identity`             | Mariner reads the page, so it asks for it uncompressed                                   |
| `Mariner-Proxy: 1`                      | The page is Mariner's to render: a backend that renders islands itself leaves them to it |

Redirects are not followed: a `302` goes to the browser as the site sent it. A `HEAD` and a `POST`'s answer pass through untouched, but for [the apps' forms](#forms) when you turn them on.

### How a Page Is Read

Mariner renders the page in its own process, with the build's server modules and the request's URL, cookies and headers. The release choice (a canary's seed, an override with `--overrides`), the cargo, Lighthouse and Helm are those of [server rendering](./server-rendering), one page view per request.

It reads a page as bytes and never decodes it whole. Every byte the site sent goes out as it came, and only what Mariner writes in (an island's attributes and HTML, the head part) is new, in UTF-8. A page with no charset in its `Content-Type` that is in another encoding (its own `<meta charset>`) keeps its bytes.

### How an Island Is Read

- **Props**: the `props` attribute, else a direct `<script type="application/json">` child. `props-from` works in a buffered page. In a streamed one the island is left to the browser, as its script may come later in the page.
- **Left alone**: an island without `ssr`, one inside a `<template>`, one a backend rendered already (`data-mariner-rendered`) or streams itself (`stream`).
- **Cargo**: an app's [embedded cargo script](./ssr-cargo#client-only-islands-and-the-embedded-script) is the page view's cargo for that app, as [a call's cargo](./ssr-cargo) is. Mariner takes the first per app outside the islands. No cargo runs for the app, and the page gets no second script.

### Buffered Pages

Mariner reads the page whole (up to 4 MiB: a larger one goes out as it came), renders its islands in one call and sends the page.

- **Each island** gets the result's attributes (its release's pinned `src`, `ssr`) and its HTML. One that could not render keeps its fallback and loses `ssr`, so it mounts in the browser. When the whole call fails, all of them do.
- **The head part** goes before `</head>`, else after `<body>`, else before the first island. It has each app's CSS file, its cargo script unless the page has one, and its Lighthouse state.
- **`Cache-Control`** is the strictest of the site's and the render's, with `private` kept. The render's is `no-store` when an app's cargo runs per request, a canary is on or an override chose.
- **Other headers**: the site's `Content-Length` and `ETag` are dropped, as the body changed (`sail serve` sends the new length). `Cookie` is added to `Vary`, and `Mariner-Release` with `--overrides`. The render's cookies (the canary seed for a new visitor) come after the site's own.

**An app that redirects** while it renders (a route guard, a loader's `redirect()`) has its island left to the browser, where it redirects again. With `--island-redirects`, or the page's `Mariner-Island-Redirects: 1`, the page is a `302` there instead: `Cache-Control: no-store`, no body, the site's other headers and cookies kept, then the render's cookies ([An Island's Redirect](./ssr-state-and-routes#an-island-s-redirect)). Such a page is never kept whole.

### Pages Streamed in Order

The page goes out as it comes from the site, and each `ssr` island is held until its app has rendered it. What follows the island waits for it. Each island is written as [`inOrderMarkup`](./ssr-streaming#writing-a-page-in-order) writes it: the app's head part before its first island, the island with its HTML, then a hidden `<mariner-swap>` that begins it before the document ends.

- **Renders start** as each island's end tag passes, in parallel across apps. There is one call in flight per app, and an app's later islands are batched into its next call. Every call has the page view's context and seed, so each app's release and cargo are chosen once.
- **The early head** comes before the first island still waiting: each app's stylesheet and a `modulepreload` of its module, known before any render.
- **What comes before the first island leaves before any render.** Mariner sends it a turn of its event loop ahead of the renders, so an island's CPU does not hold it ([what that measured](./ssr-streaming#what-it-costs)).
- **The headers** go out before the first byte: `Cache-Control: no-store, private`, `X-Accel-Buffering: no`, and the seed cookie for every visitor without one.
- **An island with no `id`** gets one (`mariner-1`, …).
- **An island that could not render** gets its fallback without `ssr` and its marker, and mounts in the browser.
- **A React island's HTML comes in parts**: its shell (Suspense fallbacks for what is still loading) with its marker, so it hydrates, then each Suspense part as it resolves. React's scripts carry the nonce of the page's `Content-Security-Policy`. What follows the island waits for its last part ([React's HTML in Parts](./ssr-streaming#react-s-html-in-parts)). A buffered page and a page in any order get it whole.
- **Load the island runtime `async`** (`<script type="module" async src="/mfe/mariner-island.js">`): a module script without it runs only once the page ended.

A failure while streaming (the site's body breaks, or Mariner's own) sends the rest of the page as the site sent it.

### Pages Streamed in Any Order

Nothing in the page waits for a render. Each `ssr` island goes out as a [`stream` island](./islands#streamed-results-stream) with its fallback. Each app's HTML follows at the end of the body, as [`streamedMarkup`](./ssr-streaming#writing-a-page-in-any-order) writes it, once its render ends.

- **Each island is written as it passes**, once its app's early head came: the app's stylesheet and a `modulepreload` of its module, written just before the island, known before any render. An island with no `id` gets one (`mariner-1`, …, never one the page uses).
- **Renders start** as each island's end tag passes, as in order: one call in flight per app, every call with the page view's context and seed. What comes before them leaves first, as in order.
- **The results go before the page's last `</body>`.** Mariner sends the page up to there as it comes. It holds that `</body>` until the site's body has ended, since it cannot know earlier that it is the last. Then it writes each app's `<template data-mariner-result>` and `<mariner-swap>` as its render ends, and the rest of the page after the last one. A page without `</body>` gets them at its end.
- **The headers** are those of a page streamed in order.
- **An app whose render fails or never comes** leaves its islands as they are: the island runtime mounts them over their fallbacks when the document ends. A call that fails before its early head writes its islands with their fallbacks and without `ssr`, so they mount at once.
- **Load the island runtime `async`**, as in order: the results swap in while the page is still arriving.

### Forms

With `--island-actions`, a form an app's React Router rendered works before the app runs in the browser, and without JavaScript. The `POST` goes to the site first, with its body. When the site answers with its page (`200`, HTML), three things follow:

1. The action of the route the URL matches runs.
2. The page's islands render with its data.
3. Its `redirect()` is the page's `303`.

Such a page is buffered whatever its mode. [Forms and Actions](./ssr-state-and-routes#forms-and-actions) has the rules: the site's CSRF check comes first, and another site's form runs nothing.

A page whose form is the site's own says `Mariner-Island-Actions: 0`. Its answer then passes through untouched, as without the option.

### Whole Pages Kept

A page can be kept whole, so the next request for it gets the same bytes without asking the site or rendering anything. It works in `sail serve`, `createMarinerHandler` and the Nitro module, never in `sail dev`, and is experimental. Two parties have to say it may be:

- **The site.** Its answer is one a shared cache may keep: `Cache-Control` with `public` or `s-maxage` and a lifetime (`s-maxage`, else `max-age`, less its `Age`). There is no `private`, `no-store` or `no-cache`, no `Set-Cookie` and no `Vary: *`. `Expires` alone is not read.
- **Every app rendered on it.** Each keeps its renders ([caching per microfrontend](./ssr-caching): `ssr: { cache }` in its `mariner.config`), and the render made the page the same for everyone its key covers: every island rendered, no cargo run per request, no canary on, no override chosen, no loader run and no cookie to set. (A canary, an override or per-request cargo makes the page `no-store`, or would give another visitor another release.)

**For how long, and for whom.** The page is kept for the shortest of the site's lifetime and the apps' `maxAge`. Its key has:

- its URL and its Helm base
- the request headers the site's `Vary` names
- per app, the release it rendered and the request headers and cookies its `vary` names

**A request for a kept page.** Before the site is asked, the proxy looks the URL up. It knows which apps the last kept page there had and asks the render service for their releases now, so a rollback, a promote or a new canary is a new key at once. It answers the kept page with its headers and an `Age`.

- A request with `Cache-Control: no-cache` (or `Pragma: no-cache`) asks the site again.
- Nothing is looked up or kept for a request with `Authorization`, `Cache-Control: no-store`, or a method other than `GET`.

**The size.** The cache is in each process (each of `--workers` has its own), 64 MiB by default, the least recently used pages going first. Set it with `--proxy-cache <size|off>` (`SAIL_PROXY_CACHE`) or `proxy: { cache: false | { maxSize } }`. `handler.pageCacheStats()` gives `{ hits, misses, entries, size, maxSize }`: pages answered from it, pages rendered to be kept. Without a store, two requests for a page not kept yet both render it.

#### A Streamed Page Is Kept Too

It is kept by the same rules, once it has gone out. Its first visitor gets the stream as always (`no-store, private`): the headers leave before Mariner has seen the page's islands, so they cannot promise anything about it. As the page ends, Mariner puts together the buffered page from what it just rendered, with nothing rendered again and nobody waiting for it, and keeps that. The next visitor gets it whole, with a buffered page's headers (`no-cache`, `Age`, `Vary`) and no stream.

It is not kept when:

- an island did not render (it failed, took longer than the timeout or redirected), or the visitor left before the end
- it is larger than `maxBody`, or an app was released again while it streamed
- the site's lifetime ran out meanwhile: the stream's own duration counts against it

Page views that ask for the page while its first stream runs each get a stream of their own, with a store too.

#### Kept Between Processes

With [a store](./ssr-caching#a-store-shared-between-processes), a page one worker kept is answered by every worker without asking the site (experimental). Turn it on where you run the proxy:

- `sail serve --proxy … --cache-store redis://host:port` (`SAIL_CACHE_STORE`), which is behind the render cache too
- `proxy: { cache: { store } }` in `createMarinerHandler`, with an unstorage storage
- the [Nitro module](./nitro)'s `proxy.cache.store`, with the name of a Nitro storage mount

A process that has no page for the URL asks the store for its descriptor (the apps, the `Vary` names, the base), then for the page under the same key. A URL the store has nothing for is not asked again for a second. Pages are kept there as their bytes with their status and headers, for the same lifetime, under `mariner:page:v1:p:{SHA-256 of the key}` (the descriptors under `mariner:page:v1:d:`).

With a store, page views of one process that ask for a page while it renders it to be kept wait for that render instead of rendering it again. Reads wait 50 ms at most, as the render cache's. The counts are `pageCacheStats().store`.

### WebSockets

A WebSocket to a path of the site's goes to the site: its live reload, a socket.io server, a channel endpoint on the same host (experimental). `sail serve --proxy` and `sail dev --proxy` pass the handshake on with [the headers above](#the-headers-your-site-gets): the visitor's cookies, `X-Forwarded-*`, `Mariner-Proxy: 1`, and as `Host` the site's, or the visitor's for [a site on a socket](#a-site-on-a-unix-socket).

Once the site switches protocols, Mariner joins the two connections and passes the bytes both ways as they come. It reads no frame, so whatever the browser and the site agree on (`permessage-deflate`, a subprotocol) works as it would without Mariner. What the site answers instead of switching (a `401`, a `403`, a `404`) goes to the browser as it came.

- **Only WebSockets, only the site's paths.** A request with `Upgrade` for another protocol (`h2c`), or for a path under `/{rootBase}/`, is answered as the plain request it also is.
- **When the site does not answer** (nothing listens, or no answer to the handshake within 30 s), the browser gets a `502`, and the log has `[mariner] proxy GET /live: http://localhost:8000 did not answer the WebSocket: …`.
- **Stopping.** A graceful stop (`SIGTERM`; Ctrl+C with `--workers`) ends the open WebSockets at once, since they have no response to finish, and the browser's code reconnects to a process that stays. A handshake after the stop began gets a `503` with `Retry-After: 1`.
- **With `--workers`**, a WebSocket stays on the worker its connection went to.
- **In `sail dev`**, Vite's HMR has ports of its own, so its WebSockets never meet the site's.

#### In Your Own Server

In your own `node:http` server, `toNodeUpgrade(handler)` from `mariner-fe/server` is the `upgrade` listener for a handler with `proxy`. Give its `wants` as the server's `shouldUpgradeCallback`, so that Node answers any other request with `Upgrade` as a plain one, and call `close()` when the server stops:

```ts
import http from 'node:http'
import { createMarinerHandler, toNodeListener, toNodeUpgrade } from 'mariner-fe/server'

const handler = createMarinerHandler({ dist: 'dist', rootBase: 'mfe', proxy: 'http://localhost:8000' })
const upgrade = toNodeUpgrade(handler)
const server = http.createServer({ shouldUpgradeCallback: upgrade.wants }, toNodeListener(handler))
server.on('upgrade', upgrade)
```

The handshake goes to the site with Node's own client, so a `fetch` option in `proxy` is not used for it. The [Nitro module](./nitro#the-site-s-websockets) passes them on too, the way each preset's server allows.

### In Front of the Site in Development

The pages' `ssr` islands render through the apps' Vite servers, buffered, in order or in any order. `--rootBase` is required, and the ready lines name the proxy: `_proxy    http://localhost:8000 outside /mfe/ (buffered)`. What differs from `sail serve --proxy`:

- **No releases**: each island's `src` is the app's dev `navigator.js`. There is no canary, override or seed cookie.
- **The CSS links** point at the apps' Vite servers, marked `data-mariner-dev`. `importmap.js` removes an app's once it has mounted, so Vite's CSS HMR takes over.
- **An app's cargo** runs once per page view (a `page` app's sample cargo), unless the page embeds its script.
- **One origin**: the page and the dev server share it, which is why `/mfe/importmap.js` and `/mfe/mariner-island.js` are root-relative. Vite's client connects as on a preview page.
- **A page's renders may take 5 s**, the dev renderer's limit. An app's first server render takes the longest.

### The Proxy in Your Own Server

`createMarinerHandler` from `mariner-fe/server` takes the same as `proxy`: the origin as a string, or `MarinerProxyOptions`:

```ts
import { createMarinerHandler, toNodeListener } from 'mariner-fe/server'
import http from 'node:http'

const handler = createMarinerHandler({
  dist: 'dist',
  rootBase: 'mfe',
  proxy: { origin: 'http://localhost:8000', mode: 'in-order', base: '/shop', timeout: 2000 },
})
http.createServer(toNodeListener(handler)).listen(3000)
```

| Option            | Default                          | What it does                                                                                                                                                                                           |
| ----------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `origin`          | (required)                       | The site's origin, or `unix:` and its socket's path ([below](#a-site-on-a-unix-socket))                                                                                                                |
| `mode`            | `buffered`                       | `buffered`, `in-order` or `any-order` (`ProxyMode`), when the page's `Mariner-Stream` says nothing                                                                                                     |
| `base`            | none                             | The Helm base, when the page's `Mariner-Base` says nothing                                                                                                                                             |
| `islandRedirects` | `false`                          | An island's redirect is the page's `302`, when the page's `Mariner-Island-Redirects` says nothing (buffered pages)                                                                                     |
| `islandActions`   | `false`                          | A [form](#forms) an app rendered runs its React Router route's action, unless the page's `Mariner-Island-Actions` says `0`                                                                             |
| `timeout`         | the `render` option's, else 3000 | A page's renders, in ms                                                                                                                                                                                |
| `maxBody`         | 4 MiB (`PROXY_MAX_BODY`)         | The largest page a buffered render reads, and the largest [form](#forms) an action gets                                                                                                                |
| `fetch`           | undici on Node, else `fetch`     | How the site is fetched (a Workers service binding's, a test's)                                                                                                                                        |
| `cache`           | `{ maxSize: 64 MiB }`            | [Whole pages kept](#whole-pages-kept): `false`, or `{ maxSize, store, storeTimeout }`: the size in bytes (`PROXY_CACHE_SIZE`), an unstorage storage shared between processes, a read's wait in ms (50) |

`toNodeListener` passes the client's address for `X-Forwarded-For`. Another adapter gives it as the handler's context (`handler(request, { address })`).

`--render` (the `render` option) may be on too: a backend can still call the render endpoint, and both share one render service. Its `--render-origin` applies to both. It is the origin of the islands' `src`, which are root-relative without it, on the proxy's own origin.

**How the site is asked.** On Node, the handler (and so `sail serve --proxy`) and `sail dev --proxy` use undici's `request()`, the engine of Node's `fetch` without fetch's own layers. Its connections stay open between requests (HTTP/1.1, as a site's reverse proxy speaks). It gives the proxy what fetch would: the body decoded as fetch decodes it, redirects left to the browser. Through the handler that took about 45 µs of CPU per proxied request, where `fetch` took about 75. Bun, Deno and Workers use their `fetch`.

### A Site on a Unix Socket

A site whose server listens on a Unix domain socket of the same machine is asked there: `--proxy unix:<path>`, or `origin: 'unix:<path>'` in `createMarinerHandler`'s `proxy` (experimental). That is uvicorn's `--uds`, gunicorn's `--bind unix:`, Puma's `unix://`, a Node server listening on a path, or an nginx `listen unix:`.

```bash
sail serve --rootBase mfe --proxy unix:/run/site/site.sock --port 3000
```

- **What the site sees** is what it sees behind a proxy on TCP: the method, body and headers, and `X-Forwarded-Host`, `-Proto` and `-For` (the visitor's, unless something in front of Mariner set them). `Host` is the host the visitor asked for, so the site writes its links and redirects as it would. The requests are plain HTTP/1.1 over the socket, their connections kept open between requests (one pool per visitor host).
- **Who may connect** is the socket file's business. Mariner's user needs write permission on it: the site server's own setting, such as gunicorn's `--umask` or nginx's directory and group.
- **When the site does not answer** (nothing listens, the file is gone) the visitor gets a `502`, as on TCP, and the log line names `unix:/run/site/site.sock`.
- **The path** is absolute, or taken from the working directory in `sail serve` and `sail dev` (the ready output prints it absolute). It is as long as a socket's path may be: 103 bytes on macOS, 107 on Linux. Not on Windows.
- **The client is Mariner's.** The handler asks the socket with undici on Node and Deno, and with Bun's own `fetch` on Bun. A `fetch` option with a `unix:` origin is a `TypeError`. The [Nitro module](#nitro) refuses a `unix:` origin: its proxy asks the site with `fetch`, which cannot reach a socket.

Mariner can listen on a socket too ([`--socket`](/api/cli/serve#unix-socket)), for a reverse proxy in front of it on the same machine (nginx's `proxy_pass http://unix:/run/mariner/mariner.sock:`). The two are independent.

### Workers, Health and Readiness

**Workers.** A page's renders run on the process's one JavaScript thread, and so does the HTML scanner. So one process renders the pages as fast as one core allows, and a page with slow islands holds up the pages behind it. `--workers <n>` (or `auto`, one per core) runs `n` processes on the port with `node:cluster`, each the whole proxy with its own render service ([Workers](/api/cli/serve#workers)). A streamed page stays on the worker its connection went to. In your own server, run the handler in each process of a `node:cluster`. With Nitro, use its `node-cluster` preset. `sail dev --proxy` stays one process.

**Probes.** Mariner never forwards `/{rootBase}/_mariner/health` and `/{rootBase}/_mariner/ready`. It answers them itself, before anything goes to the site ([Health and Readiness](./ssr-production#health-and-readiness)):

- `/health` is `200` whenever the process answers. It never asks the site.
- `/ready` is `200` once the server modules and the cargo are imported ([`--warm`](./ssr-production#warming)) and the process is not stopping, else `503`.

```yaml
livenessProbe:
  httpGet: { path: /mfe/_mariner/health, port: 3000 }
readinessProbe:
  httpGet: { path: /mfe/_mariner/ready, port: 3000 }
  periodSeconds: 2
lifecycle:
  preStop:
    sleep: { seconds: 5 }
```

A probe at a page of the site would fail whenever the site does. A failing liveness probe restarts every Mariner process at once, cold, and the site is still down when they come back. A failing readiness probe takes every one of them out of the load balancer, so the visitors get no answer at all instead of the site's error page or Mariner's `502`. The site has its own probes.

**Stopping.** On `SIGTERM`, `/ready` turns `stopping` at once, and the pages being sent finish (10 s at most, a streamed page included) before the process exits. The `preStop` pause gives the load balancers time to stop sending new connections first.

### Nitro

The [Nitro module](./nitro#mariner-in-front-of-the-page) takes the same as `proxy`, all but `fetch`, and an `http(s)` origin only: a `unix:` one is refused at build time. It bundles the apps' server modules into the server build, so the proxy runs on any Nitro preset, Cloudflare Workers included (with `nodejs_compat`, which Nitro's presets turn on):

```ts
// nitro.config.ts
import { defineConfig } from 'nitro'
import { mariner } from 'mariner-fe/nitro'

export default defineConfig({
  modules: [mariner({ dist: './dist', rootBase: 'mfe', proxy: 'https://backend.internal' })],
})
```

It mounts on every path. Nitro's route rules still apply to the site's pages, and the module warns about the two that would break them: a storable `Cache-Control`, and a cache that does not key the release cookies. The site's [WebSockets](./nitro#the-site-s-websockets) go through as well.

### Laravel

The [Laravel package](./laravel#proxy-mode) has a proxy mode, on a request that carries `Mariner-Proxy` or with `MARINER_PROXY=true`. Its middleware then renders nothing and streams nothing. It leaves the islands' `ssr`, writes the cargo scripts of `Mariner::cargo()`, and sends `Mariner-Stream`, `Mariner-Base` and `Mariner-Island-Redirects` from the route's parameters and its config. So a route that says `mariner:/shop,in-order` streams in order behind Mariner too, and `mariner:stream` in any order.

In development, `sail dev --proxy` in front of `php artisan serve` does the same ([Mariner in front in development](./laravel#mariner-in-front-in-development)).

### A Demo to Run

In the repository, `pnpm client:harbor:ssr` runs [Harbor](../examples/showcase), the playground's demo shop, this way: six apps in three frameworks (vue-router, React Router with loaders, plain TypeScript), a small site serving its page with every island `ssr`, and `sail serve --proxy` in front of it on `http://localhost:8083/catalog`. Add `--dev` for `sail dev --proxy`, and `--mode in-order` or `--mode any-order` to stream the pages.

### Limits

- A page is kept whole without a store only in the process that rendered it, and requests that miss at once each render it ([Whole Pages Kept](#whole-pages-kept)).
- A streamed page's own answer is always `no-store`: the browser and any cache in front of Mariner keep nothing of it, even when Mariner keeps the page.
- In the Nitro module, what a WebSocket keeps of its handshake depends on the preset ([the site's WebSockets](./nitro#the-site-s-websockets)).
- A page in another charset than UTF-8 passes through without its islands rendered. One that says no charset is read as bytes: its own stay as they came, and the HTML written in is UTF-8, which such a page reads wrong outside ASCII.
- In attributes, Mariner decodes numeric character references and `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&nbsp;` (what template engines write). Another named reference is read as written.
- A buffered page is read whole: a page that streams on purpose should say `Mariner-Stream: in-order`.
- An island's redirect is the page's only when buffered: a streamed page has sent its status before its islands render.
- A form larger than `maxBody` goes to the site alone, and no action runs ([Forms](#forms)).
