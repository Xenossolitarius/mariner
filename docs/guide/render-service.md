# The Render Service Over HTTP

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

For a backend in a language that has no package, or for one you want to write yourself. With Laravel, Python, Rails, Spring Boot, ASP.NET Core, Go, Phoenix or Axum, the [package](./backends) makes these calls for you.

`sail serve --render` answers `POST /{rootBase}/_mariner/render`: the same service as `createMarinerRenderer`, for a backend in any language, one HTTP call per page view. It runs in the server that serves the build, so the release it picks for an app, the cargo it runs and the module the island loads are the ones that server answers the browser with.

```bash
SAIL_RENDER_SECRET=… sail serve --render --rootBase cdn --render-origin https://cdn.example.com
```

```bash
curl -X POST http://mariner.internal:3000/cdn/_mariner/render \
  -H "Authorization: Bearer $SAIL_RENDER_SECRET" -H 'Content-Type: application/json' \
  -d '{
    "islands": [{ "app": "catalog", "id": "catalog-1", "props": { "category": "compasses" } }],
    "request": { "url": "https://www.example.com/shop", "headers": { "cookie": "mariner_seed=…", "accept-language": "de" } },
    "nonce": "r4nd0m"
  }'
```

```json
{
  "islands": [
    {
      "app": "catalog",
      "id": "catalog-1",
      "html": "<ul class=\"products\">…</ul>",
      "attributes": { "src": "https://cdn.example.com/cdn/catalog/navigator-Hk3xQ9aB.js", "ssr": "" },
      "release": "v14",
      "ms": 12
    }
  ],
  "head": "<link rel=\"stylesheet\" href=\"…/catalog/style-Vb2kq0sT.css\" data-mariner-css=\"catalog\" nonce=\"r4nd0m\"><script type=\"application/json\" data-mariner=\"cargo\" data-app=\"catalog\" nonce=\"r4nd0m\">…</script>",
  "context": "eyJ2Ijox…",
  "cacheControl": "no-store",
  "cookies": []
}
```

## What the backend does

The JSON is `renderIslands`' input and result ([the endpoint in the Server API](/api/server#the-render-endpoint), with its status codes). With it, the backend does this:

- **Forward the visitor's request**: its absolute `url` and the headers the choice and the renders read: `cookie` (the canary seed, an override's cookie), `mariner-release` (an override, with `--overrides`), and what the apps render by (`accept-language`, `user-agent`), plus `x-forwarded-proto: https` when the URL is not https but the visitor's connection was. Leave out what the apps have no business reading (`authorization`)
- **Put `head` before the page's `</head>`**, once: each app's CSS file and its cargo (the browser reads it instead of running the cargo again), its Lighthouse state, then the renders' own head tags. The tags carry the `nonce` you sent: the page's CSP nonce
- **Write each island** as `<mariner-island id name props>` with its `attributes` (`src`, and `ssr` with the HTML) and its `html` inside. An island without `html` keeps the fallback you would have written anyway, and mounts in the browser (`error` says why)
- **Send `cacheControl`** as the page's `Cache-Control` and each of `cookies` as a `Set-Cookie`: a visitor's first page view under a canary draws their seed there, and the next one must send it back

The endpoint is for your servers, not the browser: it sends no CORS headers. Set `SAIL_RENDER_SECRET` (read from the environment only, never a flag) and send it as `Authorization: Bearer …`; without it whoever reaches the server can call the endpoint, and `sail serve` warns at start. `--render-origin` is the origin the browser loads the build from (the islands' `src`, the CSS links and the apps' asset URLs); without it the URLs are root-relative, for a page on the same origin as `sail serve`.

## One call per island: the context

A backend that renders its template top to bottom may ask for each island where it meets it, rather than collecting them first. Send each call's `context` with the next one of the same page view: the releases, the cargo values and each app's Lighthouse state of the calls before are kept (no second cargo run, no other side of a canary), and `head` has only the apps new to the page view (and the Lighthouse state that changed), so collect the heads and put them all before `</head>` (or [stream the page](./ssr-streaming)). The token is opaque and belongs to one page view: never reuse it for another visitor's page. One it cannot read is ignored (the call chooses afresh).

## One call per microfrontend

Each microfrontend renders as if it were alone on the page, so a page view's islands may go in one call per app, in parallel, to any instance of the service: the page is the same as with one call for the page. One call per page stays the simpler default.

- **The same seed in every call.** For a visitor without a `mariner_seed` cookie, draw one per page view (up to 64 of `A-Z a-z 0-9 _ -`; Mariner draws 12 random bytes as base64url) and send it as `seed` in each call. A canary uses it in place of a seed of its own, so every app is split with one seed, and a call whose canary used it returns its `Set-Cookie`: identical in each such call, set it once. A call with no canary on returns no cookie. A request with a seed (its cookie) ignores the field
- **The heads in the page's app order.** Each call's `head` is its app's part: the CSS link, the cargo, the Lighthouse and Pinia state, then the renders' head tags. Joined in the order the apps' first islands have on the page (skipping empty ones, with a newline), they are byte for byte the `head` one call gives
- **The strictest `cacheControl`**: `no-store` when any call says so. The cookies once by name
- **The next call** sends every call's `context` as an array: `"context": ["eyJ2Ijox…", "eyJ2Ijox…"]`. The service merges them (their releases, cargo and state; the apps they list; the first seed) and returns one token for all

## A whole page: the page endpoint

A backend that has its page in hand once the template ran (a middleware) may post the whole page instead: `POST /{rootBase}/_mariner/page`, answered wherever the render endpoint is (`sail serve --render`, the handler's `render`, the Nitro module's `render`, `sail dev`), with the same secret. Mariner renders it exactly as [the proxy](./proxy) renders a buffered page: the islands written with `ssr` in one call, each answer in place, the head part before `</head>`, the page's cargo scripts taken as the call's cargo, its CSP nonce on what it adds. The backend writes only the island tags (and any cargo scripts) and sends what comes back.

```bash
curl -X POST http://mariner.internal:3000/cdn/_mariner/page \
  -H "Authorization: Bearer $SAIL_RENDER_SECRET" -H 'Content-Type: application/json' \
  -d '{
    "html": "<!doctype html><html><head><title>Shop</title></head><body><mariner-island ssr name=\"catalog\" props=\"{}\">Loading…</mariner-island></body></html>",
    "request": { "url": "https://www.example.com/shop", "headers": { "cookie": "mariner_seed=…" } },
    "headers": { "cache-control": "private, max-age=60" }
  }'
```

```json
{
  "html": "<!doctype html><html><head><title>Shop</title><link rel=\"stylesheet\" …></head><body><mariner-island ssr name=\"catalog\" props=\"{}\" src=\"…/navigator-Hk3xQ9aB.js\"><ul class=\"products\">…</ul></mariner-island></body></html>",
  "headers": { "cache-control": "no-store, private" },
  "cookies": [],
  "islands": [{ "app": "catalog" }],
  "rendered": true
}
```

Send `html`, set `headers['cache-control']` as the page's `Cache-Control`, add `headers.vary`'s names to its `Vary`, append each of `cookies` as a `Set-Cookie`, and log the `islands` that have an `error` (they mount in the browser). When the call fails, send the page as it was without `ssr` on its islands. One call per page view, buffered.

Or pipe the page: post its bytes as they are (`Content-Type: text/html`), the visitor's URL and the page's headers as the call's headers, and copy what comes back to the visitor as it arrives. The answer is the page itself with its `Cache-Control`, `Vary` and `Set-Cookie` as the answer's headers, so neither side builds or reads JSON, and with `Mariner-Stream: in-order` or `any-order` it comes streamed, as the [proxy](./proxy) streams a page:

```bash
curl -N -X POST http://mariner.internal:3000/cdn/_mariner/page \
  -H "Authorization: Bearer $SAIL_RENDER_SECRET" -H 'Content-Type: text/html; charset=utf-8' \
  -H 'Mariner-Url: https://www.example.com/shop' -H 'Mariner-Page-Cache-Control: private, max-age=60' \
  -H 'Mariner-Stream: in-order' -H 'Cookie: mariner_seed=…' \
  --data-binary '<!doctype html><html><head><title>Shop</title></head><body><mariner-island ssr name="catalog" props="{}">Loading…</mariner-island></body></html>'
```

Until the answer's first byte, a failure leaves the page as it was without `ssr`; after it, the answer is the page. The headers and what the answer carries are in [the pipe in the Server API](/api/server#the-pipe). The packages in `integrations/` (Go, Python, Ruby, Java, .NET, Elixir, Rust) do all of it in a middleware ([the page endpoint in the Server API](/api/server#the-page-endpoint), with its fields and status codes), through the pipe by default or, with `MARINER_PAGE_FORM=json`, in the JSON form (buffered only: for each island's result as data, or calls passing an intermediary that refuses HTML request bodies; [the packages' side](/api/server#the-packages-side)). The [Laravel package](./laravel#the-pipe-form) pipes the page with `MARINER_PAGE_FORM=pipe`; by default it places the islands itself through the render endpoint.

A Node backend renders in its own process instead, with no call over HTTP: [`mariner-fe/express`](./express) is a middleware doing the same over `createMarinerRenderer` (and streams the page in order or in any order), and the page's code is the same as the proxy's. A Next.js app renders its islands in its Server Components: [`mariner-fe/next`](./next), `<MarinerIsland>` over `createMarinerRenderer`, streamed through Suspense. A Nuxt app renders them in its Vue components: [`mariner-fe/nuxt`](./nuxt), a module whose `<MarinerIsland>` renders through `useAsyncData` and writes its head part with `useHead`. Both render over HTTP too, with this endpoint in place of the renderer (`url`, `MARINER_RENDER_URL`): the same components, Next's edge runtime and Nuxt's edge presets included.

## Timeouts and fallbacks

A call takes at most `--render-timeout` (3000 ms by default): the islands not rendered by then come back without `html` and keep their fallbacks, with `src` still pinned and the cargo still embedded, so they mount in the browser with the release and data the page view chose. An app that throws, one without `ssr`, or one the dir does not have fails its own island alone; the call answers `200` with the others. Give your HTTP client a timeout a little above the render timeout, and on any failure of the call itself (the server down, a `4xx`, a `5xx`) send the page with the fallbacks: every island still mounts in the browser, only later.

The timeout stops the waiting, not the render: JavaScript cannot be interrupted, so a render that never ends (a loop that does not stop, a regular expression that backtracks for ever) holds its thread. In the process's own thread that is the whole server; with [render threads](./ssr-production#render-threads) it is one thread, which is stopped and replaced.

## The endpoint in `sail dev`

`sail dev` answers `POST /{rootBase}/_mariner/render` too, with the same JSON in and out, so the backend's helper works against it while you develop: point it at the dev server, and the pages your backend renders run the apps from their sources, with HMR. Its ready lines mark the `ssr` apps and name the endpoint (`_render   POST /cdn/_mariner/render`).

```bash
sail dev --rootBase cdn
curl -X POST http://localhost:3000/cdn/_mariner/render -H 'Content-Type: application/json' \
  -d '{ "islands": [{ "app": "catalog", "id": "catalog-1" }], "request": { "url": "http://localhost:8000/shop" } }'
```

```json
{
  "islands": [
    {
      "app": "catalog",
      "id": "catalog-1",
      "html": "<ul class=\"products\">…</ul>",
      "attributes": { "src": "http://localhost:3000/cdn/catalog/navigator.js", "ssr": "" },
      "ms": 9
    }
  ],
  "head": "<link rel=\"stylesheet\" href=\"http://localhost:3000/cdn/catalog/src/App.vue?vue&amp;type=style&amp;index=0&amp;lang.css\" data-mariner-css=\"catalog\" data-mariner-dev>\n<script type=\"application/json\" data-mariner=\"cargo\" data-app=\"catalog\">…</script>",
  "context": "eyJ2Ijox…",
  "cacheControl": "no-store",
  "cookies": []
}
```

What differs from `sail serve --render`:

- **The apps' sources**, each through its own Vite dev server's SSR environment, as [the preview pages](./ssr-apps#in-the-dev-preview-pages) render them: an edit renders anew on the next call
- **No releases**: each island's `src` is the app's dev `navigator.js` (no pinning, no `?mariner_cargo=page`), and no island has a `release`
- **The head part** links the CSS modules the render imported, from the app's Vite server, marked `data-mariner-dev`; then each app's cargo once, then the renders' head tags. The page loads `sail dev`'s `importmap.js` first, as any page running dev apps does ([the dev import map](./dev-server#the-dev-import-map)), and that script removes an app's `data-mariner-dev` links once the app's first island mounted: its styles are then Vite's own `<style>`s, which CSS HMR updates. A build's CSS file link (no `data-mariner-dev`) is never removed
- **`context` carries the cargo values** and each app's Lighthouse state: a call with it runs no cargo for the apps it lists and leaves their head part out, as in production. A call's `cargo` ([from the backend](./ssr-cargo)) wins over both; an app's mode is its `mariner.config`'s `cargo.mode` (else `build`, as `sail build` without `--cargo`), so set it there for an app the command line makes `runtime` or `inline`, or dev refuses its value. A `page` app given none gets the context's, else a run of its sample `cargo.ts`, else `null`. Lighthouse works as on a server: each app's graph per page view, its state script in the head, the beacons the running apps' sources define with a literal `initial` read as the import map notes them
- **`no-store` and no cookies**, always: no canary, no override
- **No secret**: `sail dev` reads no `SAIL_RENDER_SECRET` and ignores an `Authorization` header, so the helper's production settings work as they are. Keep the dev server off networks you do not trust
- **It always renders**: `sail dev --no-ssr` and a page's `?ssr=0` are the preview pages' switches, not the endpoint's. An app that is not running, one without `ssr: true` in its `mariner.config` and one whose render fails get `error` and keep their fallback (with `src` when the app runs: it mounts in the browser); a call takes at most 5 seconds

The checks and answers are `sail serve --render`'s: `405` with `Allow: POST` for another method, `413` past 2 MiB, `400` for a body that is not JSON, more than 64 islands or input it cannot take, and no CORS headers.

[The page endpoint](#a-whole-page-the-page-endpoint) is answered alike, at `POST /{rootBase}/_mariner/page`: a page posted whole (as JSON or piped, streamed too), its islands rendered from the sources with the dev URLs and links above, no secret, at most 5 seconds, no seed cookie.

`next dev` and `nuxt dev` find it by themselves: each `sail dev` notes its origin, root base and working directory in a file of the user's temp dir (`mariner-dev-{uid}/{pid}.json`, removed when it stops), and [`mariner-fe/next`](./next#in-development) and [`mariner-fe/nuxt`](./nuxt#in-development) in development render through the one nearest their own directory, with `importmap.js?island` as the page's runtime: the map, the preambles, then the island runtime.
