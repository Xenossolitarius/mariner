# Mariner in Front of the Site

::: warning Experimental
This is the roadmap's delivery 2 (step 7), and it may change in a minor release. Done: `sail serve --proxy`, `createMarinerHandler({ proxy })` and the Nitro module's `proxy`, buffered pages and pages streamed in order and in any order, whole pages kept, the site's WebSockets, `sail dev --proxy`, and the Laravel package's proxy mode.
:::

With the [render service](./server-rendering#the-render-service-over-http), your backend calls Mariner while it builds a page. With the proxy it does not call anything: Mariner stands in front of the site, passes every request on to it, and renders the `ssr` islands of the HTML pages that come back. The site writes island tags as it would for client-only islands, with `ssr`, and needs no helper, no secret and no second request.

```bash
sail build --all --rootBase mfe
sail serve --rootBase mfe --proxy http://localhost:8000
```

The paths under `/mfe/` are Mariner's: it answers them as [`sail serve`](./serve-mode) does (the apps' modules, `importmap.js`, the island runtime, cargo). Every other path goes to the site at `http://localhost:8000`. The proxy needs a `--rootBase`, so that the two never share a path.

Mariner renders the page in its own process, with the build's server modules, the request's URL, cookies and headers: the release choice (a canary's seed, an override with `--overrides`), the cargo, Lighthouse and Helm are those of [server rendering](./server-rendering), one page view per request. It never renders the whole document: the site keeps the page, and Mariner fills its islands.

::: tip Try it
In the repository, `pnpm client:harbor:ssr` runs [Harbor](../examples/showcase), the playground's demo shop, this way: six apps in three frameworks (vue-router, React Router with loaders, plain TypeScript), a small site serving its page with every island `ssr`, and `sail serve --proxy` in front of it on `http://localhost:8083/catalog`. Add `--dev` for `sail dev --proxy`, `--mode in-order` or `--mode any-order` to stream the pages.
:::

## What passes through

Mariner forwards a request with its method, its body (streamed) and its headers, without the ones that belong to one connection (`Connection`, `Keep-Alive`, `Transfer-Encoding`, …) and `Host`. It adds:

| Header                                  | Value                                                                                    |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| `X-Forwarded-Host`, `X-Forwarded-Proto` | The host and scheme the browser asked for, unless something in front of Mariner set them |
| `X-Forwarded-For`                       | The client's address, after the list it came with                                        |
| `Accept-Encoding: identity`             | Mariner reads the page, so it asks for it uncompressed                                   |
| `Mariner-Proxy: 1`                      | The page is Mariner's to render: a backend that renders islands itself leaves them to it |

Redirects are not followed: a `302` goes to the browser as the site sent it. Mariner reads only a `200` answer to a `GET` whose type is `text/html` in UTF-8 (or with no charset). Everything else passes through untouched: JSON, files, a `404` page, a `HEAD`, a `POST`'s answer (but for [the apps' forms](#forms), when you turn them on). A page with no `ssr` island goes out byte for byte as it came.

Mariner reads a page as bytes and never decodes it whole: every byte the site sent goes out as it came, and only what Mariner writes in (an island's attributes and HTML, the head part) is new, in UTF-8. A page with no charset in its `Content-Type` that is in another encoding (its own `<meta charset>`) keeps its bytes.

## WebSockets

A WebSocket to a path of the site's goes to the site: its live reload, a socket.io server, a channel endpoint on the same host (experimental). `sail serve --proxy` and `sail dev --proxy` pass the handshake on with the headers above (the visitor's cookies, `X-Forwarded-*`, `Mariner-Proxy: 1`; `Host` the site's, or the visitor's for [a site on a socket](#a-site-on-a-unix-socket)). Once the site switches protocols, Mariner joins the two connections and passes the bytes both ways as they come. It reads no frame, so whatever the browser and the site agree on (`permessage-deflate`, a subprotocol) works as it would without Mariner. What the site answers instead of switching (a `401`, a `403`, a `404`) goes to the browser as it came.

- **Only WebSockets, only the site's paths**: a request with `Upgrade` for another protocol (`h2c`), or for a path under `/{rootBase}/`, is answered as the plain request it also is
- **When the site does not answer** (nothing listens, or no answer to the handshake within 30 s), the browser gets a `502`, and the log has `[mariner] proxy GET /live: http://localhost:8000 did not answer the WebSocket: …`
- **Stopping**: a graceful stop (`SIGTERM`; Ctrl+C with `--workers`) ends the open WebSockets at once, since they have no response to finish, and the browser's code reconnects to a process that stays. A handshake after the stop began gets a `503` with `Retry-After: 1`
- **With `--workers`**, a WebSocket stays on the worker its connection went to
- **In `sail dev`**, Vite's HMR has ports of its own, so its WebSockets never meet the site's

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

## What the site writes

The islands are the tags of the [Islands guide](./islands), with `ssr` and their fallback:

```html
<mariner-island name="shop" ssr props='{"category":"tea"}'>
  <p>Loading the shop…</p>
</mariner-island>
```

- **Props**: the `props` attribute, else a direct `<script type="application/json">` child. `props-from` works in a buffered page; in a streamed one the island is left to the browser (its script may come later in the page)
- **Left alone**: an island without `ssr`, one inside a `<template>`, one a backend rendered already (`data-mariner-rendered`) or streams itself (`stream`)
- **Cargo**: an app's [embedded cargo script](./server-rendering#client-only-islands-and-the-embedded-script) (`<script type="application/json" data-mariner="cargo" data-app="shop">`, the first per app outside the islands) is the page view's cargo for that app, as [a call's cargo](./server-rendering#cargo-from-the-backend) is: no run, and no second script in the page
- **The nonce**: Mariner reads it from the page's `Content-Security-Policy` header and puts it on what it adds

Four response headers tell Mariner how to send the page. It reads them and removes them:

| Header                     | Value                                                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Mariner-Stream`           | `buffered`, `in-order` or `any-order` (below; `false` is `buffered`, `true` `any-order`). Another value is ignored with a warning. None: `--proxy-mode`                                    |
| `Mariner-Base`             | The page's [Helm base](./helm) (`/shop`; empty: none): the apps' routes match the page URL's path under it. None: `--proxy-base`. The browser needs it too: `window.__MARINER__.helm.base` |
| `Mariner-Island-Redirects` | `1` (`true`): an island that redirects while it renders [redirects the page](#buffered-pages); `0` (`false`): not this page. None: `--island-redirects`                                    |
| `Mariner-Island-Actions`   | `0` (`false`): a form posted to this page is the site's own, no app's [action](#forms) runs. None: `--island-actions`                                                                      |

## Buffered pages

The default. Mariner reads the page whole (up to 4 MiB: a larger one goes out as it came), renders its islands in one call and sends the page:

- Each island gets the result's attributes (its release's pinned `src`, `ssr`) and its HTML. One that could not render keeps its fallback and loses `ssr`, so it mounts in the browser; when the whole call fails, all of them do
- The head part (each app's CSS file, its cargo script unless the page has one, its Lighthouse state) goes before `</head>`, else after `<body>`, else before the first island
- `Cache-Control` is the strictest of the site's and the render's (`no-store` when an app's cargo runs per request, a canary is on or an override chose), `private` kept. The site's `Content-Length` and `ETag` are dropped (the body changed; `sail serve` sends the new length), `Cookie` is added to `Vary` (and `Mariner-Release` with `--overrides`), and the render's cookies (the canary seed for a new visitor) come after the site's own
- An app that redirects while it renders (a route guard, a loader's `redirect()`) has its island left to the browser, where it redirects again. With `--island-redirects`, or the page's `Mariner-Island-Redirects: 1`, the page is a `302` there instead: `Cache-Control: no-store`, no body, the site's other headers and cookies kept, then the render's cookies ([An island's redirect](./server-rendering#an-island-s-redirect)). Such a page is never kept whole

### Forms

With `--island-actions`, a form an app's React Router rendered works before the app runs in the browser, and without JavaScript. The `POST` goes to the site first, with its body; when the site answers with its page (`200`, HTML), the action of the route the URL matches runs, the page's islands render with its data, and its `redirect()` is the page's `303`. Such a page is buffered whatever its mode. [Forms and actions](./server-rendering#forms-and-actions) has the rules: the site's CSRF check comes first, and another site's form runs nothing.

A page whose form is the site's own says `Mariner-Island-Actions: 0`: its answer passes through untouched, as without the option.

### Whole pages kept

A page can be kept whole, so the next request for it gets the same bytes without asking the site or rendering anything (experimental; `sail serve`, `createMarinerHandler` and the Nitro module; never `sail dev`). Two parties have to say it may be:

- **The site.** Its answer is one a shared cache may keep: `Cache-Control` with `public` or `s-maxage` and a lifetime (`s-maxage`, else `max-age`, less its `Age`), and no `private`, `no-store` or `no-cache`, no `Set-Cookie`, no `Vary: *`. `Expires` alone is not read
- **Every app rendered on it.** Each keeps its renders ([caching per microfrontend](./server-rendering#caching-per-microfrontend): `ssr: { cache }` in its `mariner.config`), and the render made the page the same for everyone its key covers: every island rendered, no cargo run per request, no canary on and no override chosen (each of those makes the page `no-store`, or would give another visitor another release), no loader run, no cookie to set

The page is kept for the shortest of the site's lifetime and the apps' `maxAge`, under a key of its URL, its Helm base, the request headers the site's `Vary` names, and per app the release it rendered and the request headers and cookies its `vary` names. Before the site is asked, the proxy looks the URL up: it knows which apps the last kept page there had, asks the render service for their releases now (a rollback, a promote or a new canary is a new key at once) and answers the kept page with its headers and an `Age`. A request asks the site again with `Cache-Control: no-cache` (or `Pragma: no-cache`), and nothing is looked up or kept for a request with `Authorization`, `Cache-Control: no-store`, or a method other than `GET`.

The cache is in each process (each of `--workers` has its own), 64 MiB by default, the least recently used pages going first: `--proxy-cache <size|off>` (`SAIL_PROXY_CACHE`), `proxy: { cache: false | { maxSize } }`, and `handler.pageCacheStats()` (`{ hits, misses, entries, size, maxSize }`: pages answered from it, pages rendered to be kept). Without a store, two requests for a page not kept yet both render it.

**A streamed page** (in order or in any order) is kept too, by the same rules, once it has gone out. Its first visitor gets the stream as always (`no-store, private`): the headers leave before Mariner has seen the page's islands, so they cannot promise anything about it. As the page ends, Mariner puts together the buffered page from what it just rendered, with nothing rendered again and nobody waiting for it, and keeps that. The next visitor gets it whole, with a buffered page's headers (`no-cache`, `Age`, `Vary`) and no stream. It is not kept when:

- an island did not render (it failed, took longer than the timeout or redirected), or the visitor left before the end
- it is larger than `maxBody`, or an app was released again while it streamed
- the site's lifetime ran out meanwhile: the stream's own duration counts against it

Page views that ask for the page while its first stream runs each get a stream of their own, with a store too.

**Between processes** (experimental): `sail serve --proxy … --cache-store redis://host:port` (`SAIL_CACHE_STORE`; [the store](./server-rendering#a-store-shared-between-processes), unstorage's, behind the render cache too), `proxy: { cache: { store } }` with an unstorage storage in `createMarinerHandler`, or the name of a Nitro storage mount in the [Nitro module](./nitro)'s `proxy.cache.store`. A process that has no page for the URL asks the store for its descriptor (the apps, the `Vary` names, the base) and then for the page under the same key, so a page one worker kept is answered by every worker without asking the site; a URL the store has nothing for is not asked again for a second. Pages are kept there as their bytes with their status and headers, for the same lifetime, under `mariner:page:v1:p:{SHA-256 of the key}` (the descriptors under `mariner:page:v1:d:`). With a store, the page views of a process asking for a page while it renders it to be kept wait for that render instead of rendering it again. Reads wait 50 ms at most, as the render cache's; the counts are `pageCacheStats().store`.

## Pages streamed in order

With `Mariner-Stream: in-order` (or `--proxy-mode in-order`), the page goes out as it comes from the site, and each `ssr` island is held until its app has rendered it; what follows the island waits for it. Each island is written as [`inOrderMarkup`](./server-rendering#in-order) writes it: the app's head part before its first island, the island with its HTML, then a hidden `<mariner-swap>` that begins it before the document ends.

- Renders start as each island's end tag passes, in parallel across apps: one call in flight per app, an app's later islands batched into its next call, every call with the page view's context and seed (each app's release and cargo chosen once)
- Before the first island still waiting, Mariner writes the early head: each app's stylesheet and a `modulepreload` of its module, known before any render
- What comes before the first island leaves before any render: Mariner sends it a turn of its event loop ahead of the renders, so an island's CPU does not hold it. On the bench's heavy page (an island of about 30 ms of CPU) the first byte came after 0.7–0.9 ms instead of about 30 ms, and on the light page 31–38% sooner. Mariner's CPU and the page's total time are unchanged
- The headers go out before the first byte: `Cache-Control: no-store, private`, `X-Accel-Buffering: no`, and the seed cookie for every visitor without one
- An island with no `id` gets one (`mariner-1`, …); an island that could not render gets its fallback without `ssr` and its marker, and mounts in the browser
- A React island's HTML comes in parts: its shell (Suspense fallbacks for what is still loading) with its marker, so it hydrates, then each Suspense part as it resolves, with React's scripts carrying the nonce of the page's `Content-Security-Policy`; what follows the island waits for its last part ([React's HTML in parts](./server-rendering#react-s-html-in-parts)). A buffered page and a page in any order get it whole
- Load the island runtime `async` (`<script type="module" async src="/mfe/mariner-island.js">`): a module script without it runs only once the page ended

A failure while streaming (the site's body breaks, or Mariner's own) sends the rest of the page as the site sent it.

## Pages streamed in any order

With `Mariner-Stream: any-order` (or `--proxy-mode any-order`), nothing in the page waits for a render. Each `ssr` island goes out as a [`stream` island](./islands#streamed-results-stream) with its fallback, and each app's HTML follows at the end of the body, as [`streamedMarkup`](./server-rendering#streamed-pages) writes it, once its render ends. A slow app holds only its own islands: for dashboards, pages of independent widgets, a slow app below the fold.

- Each island is written as it passes, once its app's early head came (each app's stylesheet and a `modulepreload` of its module, written just before the island, known before any render); an island with no `id` gets one (`mariner-1`, …, never one the page uses)
- Renders start as each island's end tag passes, as in order: one call in flight per app, every call with the page view's context and seed. What comes before them leaves first, as in order
- The results go before the page's last `</body>`: Mariner sends the page up to there as it comes, holds that `</body>` until the site's body has ended (it cannot know earlier that it is the last), then writes each app's `<template data-mariner-result>` and `<mariner-swap>` as its render ends, and the rest of the page after the last one. A page without `</body>` gets them at its end
- The headers are those of a page streamed in order: `no-store, private`, `X-Accel-Buffering: no`, the seed cookie
- An app whose render fails or never comes leaves its islands as they are: the island runtime mounts them over their fallbacks when the document ends. A call that fails before its early head writes its islands with their fallbacks and without `ssr`, so they mount at once
- Load the island runtime `async`, as in order: the results swap in while the page is still arriving

## In development: `sail dev --proxy`

`sail dev` stands in front of the site the same way, rendering the apps from their sources:

```bash
sail dev --rootBase mfe --proxy http://localhost:8000
```

Open the dev server's URL: every path outside `/mfe/` is the site's, and its pages' `ssr` islands render through the apps' Vite servers, buffered, in order or in any order as above. What differs from `sail serve --proxy`:

- No releases: each island's `src` is the app's dev `navigator.js`; no canary, override or seed cookie
- The CSS links point at the apps' Vite servers, marked `data-mariner-dev`: `importmap.js` removes an app's once it has mounted, so Vite's CSS HMR takes over
- An app's cargo runs once per page view (a `page` app's sample cargo), unless the page embeds its script
- The page and the dev server share one origin: load `/mfe/importmap.js` and `/mfe/mariner-island.js` root-relative. Vite's client connects as on a preview page, so a component's edit applies in place on the site's page
- A page's renders may take the dev renderer's 5 s (an app's first server render takes the longest)

The flags are `sail serve`'s, below (`--proxy`, `--proxy-mode`, `--proxy-base` and their variables); `--rootBase` is required. The ready lines name it: `_proxy    http://localhost:8000 outside /mfe/ (buffered)`.

## Options

`sail serve` (and `sail dev`, but for `--render-timeout`):

| Flag                    | Variable              | Default    |                                                                                                                                    |
| ----------------------- | --------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `--proxy <origin>`      | `SAIL_PROXY`          | off        | The site's origin (`http://localhost:8000`: no path), or [`unix:<path>`](#a-site-on-a-unix-socket). Needs `--rootBase`             |
| `--proxy-mode <mode>`   | `SAIL_PROXY_MODE`     | `buffered` | A page's mode when its `Mariner-Stream` header says nothing: `buffered`, `in-order` or `any-order`                                 |
| `--proxy-base <path>`   | `SAIL_PROXY_BASE`     | none       | The pages' Helm base when their `Mariner-Base` header says nothing                                                                 |
| `--island-redirects`    |                       | off        | A buffered page whose island redirects while it renders is a `302` there, when its `Mariner-Island-Redirects` header says nothing  |
| `--island-actions`      |                       | off        | A [form](#forms) an app rendered runs its route's action on the server, unless the page's `Mariner-Island-Actions` header says `0` |
| `--proxy-cache <size>`  | `SAIL_PROXY_CACHE`    | `64m`      | `sail serve` only: [whole pages kept](#whole-pages-kept) in each process, a size or `off`                                          |
| `--render-timeout <ms>` | `SAIL_RENDER_TIMEOUT` | `3000`     | How long a page's renders may take; past it, the islands not rendered mount in the browser                                         |

`--render` may be on too: a backend can still call the render endpoint, and both share one render service. Its `--render-origin` applies to both (the islands' `src`; without it they are root-relative, on the proxy's own origin).

In your own server, `createMarinerHandler` from `mariner-fe/server` takes the same as `proxy`: the origin as a string, or `MarinerProxyOptions`:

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

| Option            | Default                          |                                                                                                                                                                                                        |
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

`toNodeListener` passes the client's address for `X-Forwarded-For`; another adapter gives it as the handler's context (`handler(request, { address })`).

On Node, `createMarinerHandler` (and so `sail serve --proxy`) and `sail dev --proxy` ask the site with undici's `request()` (the engine of Node's `fetch`, without fetch's own layers), with its connections kept open between requests (HTTP/1.1, as a site's reverse proxy speaks), and give the proxy what fetch would (the body decoded as fetch decodes it, redirects left to the browser): through the handler, about 45 µs of CPU per proxied request where `fetch` took about 75. Bun, Deno and Workers use their `fetch`.

## A site on a Unix socket

A site whose server listens on a Unix domain socket of the same machine (uvicorn's `--uds`, gunicorn's `--bind unix:`, Puma's `unix://`, a Node server listening on a path, an nginx `listen unix:`) is asked there: `--proxy unix:<path>`, or `origin: 'unix:<path>'` in `createMarinerHandler`'s `proxy` (experimental).

```bash
sail serve --rootBase mfe --proxy unix:/run/site/site.sock --port 3000
```

- **What the site sees** is what it sees behind a proxy on TCP: the method, body and headers, `X-Forwarded-Host`, `-Proto` and `-For` (the visitor's, unless something in front of Mariner set them), and `Host` the host the visitor asked for, so the site writes its links and redirects as it would. The requests are plain HTTP/1.1 over the socket, their connections kept open between requests (one pool per visitor host).
- **Who may connect** is the socket file's business: Mariner's user needs write permission on it (the site server's own setting, such as gunicorn's `--umask` or nginx's directory and group).
- **When the site does not answer** (nothing listens, the file is gone) the visitor gets a `502`, as on TCP, and the log line names `unix:/run/site/site.sock`.
- **The path**: absolute, or taken from the working directory in `sail serve` and `sail dev` (the ready output prints it absolute); as long as a socket's path may be (103 bytes on macOS, 107 on Linux). Not on Windows.
- **Node's client only**: the handler asks the socket with undici, on Node. A `fetch` option with a `unix:` origin is a `TypeError`, and the [Nitro module](#nitro) refuses a `unix:` origin: its proxy asks the site with `fetch`, which cannot reach a socket.

Mariner can listen on a socket too ([`--socket`](/api/cli#unix-socket)), for a reverse proxy in front of it on the same machine (nginx's `proxy_pass http://unix:/run/mariner/mariner.sock:`); the two are independent.

## Every core: `--workers`

A page's renders run on the process's one JavaScript thread, and so does the HTML scanner: one process renders the pages as fast as one core allows, and a page with slow islands holds up the pages behind it. `sail serve --proxy <origin> --workers <n>` (or `auto`, one per core) runs `n` processes on the port with `node:cluster`, each the whole proxy with its own render service ([Workers](/api/cli#workers)); a streamed page stays on the worker its connection went to. In your own server, run the handler in each process of a `node:cluster`; with Nitro, its `node-cluster` preset. `sail dev --proxy` stays one process.

## Health and readiness

The proxy never forwards `/{rootBase}/_mariner/health` and `/{rootBase}/_mariner/ready`: Mariner answers them itself, before anything goes to the site (experimental; `GET` or `HEAD`, `no-store`, no CORS, no secret):

- `/health`: `200` `{"status":"ok"}` whenever the process answers. It never asks the site.
- `/ready`: `200` `{"status":"ready"}` once the server modules and the cargo are imported (`--warm`, [Health and readiness](./server-rendering#health-and-readiness)) and the process is not stopping; else `503` `warming` or `stopping`, with `Retry-After: 1`.

Point the orchestrator's liveness probe at `/health` and its readiness probe at `/ready`, never at a page of the site. A probe through the proxy would fail whenever the site does. A failing liveness probe restarts every Mariner process at once, cold, and the site is still down when they come back. A failing readiness probe takes every one of them out of the load balancer, so the visitors get no answer at all instead of the site's error page or Mariner's `502`. The site has its own probes.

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

On `SIGTERM`, `/ready` turns `stopping` at once, and the pages being sent finish (10 s at most, a streamed page included) before the process exits. The `preStop` pause gives the load balancers time to stop sending new connections first. The [server rendering guide](./server-rendering#health-and-readiness) has the whole Kubernetes example, with a `startupProbe` for `--workers`.

## Nitro

The [Nitro module](./nitro#mariner-in-front-of-the-page) takes the same as `proxy` (all but `fetch`, and an `http(s)` origin only: a `unix:` one is refused at build time), and bundles the apps' server modules into the server build, so the proxy runs on any Nitro preset, Cloudflare Workers included (with `nodejs_compat`, which Nitro's presets turn on):

```ts
// nitro.config.ts
import { defineConfig } from 'nitro'
import { mariner } from 'mariner-fe/nitro'

export default defineConfig({
  modules: [mariner({ dist: './dist', rootBase: 'mfe', proxy: 'https://backend.internal' })],
})
```

It mounts on every path; Nitro's route rules still apply to the site's pages, and the module warns about the two that would break them (a storable `Cache-Control`, a cache that does not key the release cookies). The site's [WebSockets](./nitro#the-site-s-websockets) go through as well.

## Laravel

The [Laravel package](./laravel#proxy-mode) has a proxy mode: on a request that carries `Mariner-Proxy` (or with `MARINER_PROXY=true`), its middleware renders nothing and streams nothing. It leaves the islands' `ssr`, writes the cargo scripts of `Mariner::cargo()`, and sends `Mariner-Stream`, `Mariner-Base` and `Mariner-Island-Redirects` from the route's parameters and its config, so a route that says `mariner:/shop,in-order` streams in order behind Mariner too, and `mariner:stream` in any order. In development, `sail dev --proxy` in front of `php artisan serve` does the same ([Mariner in front in development](./laravel#mariner-in-front-in-development)).

## Limits

- A page is kept whole without a store only in the process that rendered it, and requests that miss at once each render it ([whole pages kept](#whole-pages-kept))
- A streamed page's own answer is always `no-store`: the browser and any cache in front of Mariner keep nothing of it, even when Mariner keeps the page
- In the Nitro module, what a WebSocket keeps of its handshake depends on the preset ([the site's WebSockets](./nitro#the-site-s-websockets))
- A page in another charset than UTF-8 passes through without its islands rendered. One that says no charset is read as bytes: its own stay as they came, and the HTML written in is UTF-8, which such a page reads wrong outside ASCII
- In attributes, Mariner decodes numeric character references and `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&nbsp;` (what template engines write); another named reference is read as written
- A buffered page is read whole: a page that streams on purpose should say `Mariner-Stream: in-order`
- An island's redirect is the page's only when buffered: a streamed page has sent its status before its islands render
- A form larger than `maxBody` goes to the site alone, and no action runs ([Forms](#forms))
