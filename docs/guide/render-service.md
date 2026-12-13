# The Render Service Over HTTP

A backend in any language can ask a Mariner server for an app's HTML with one HTTP call, and put it into the page it makes. This page is about that call: for a language that has no package, or for a package of your own. With Laravel, Python, Rails, Spring Boot, ASP.NET Core, Go, Phoenix or Axum, the [package](./backends) makes it for you.

<Diagram label="Way 5: the build makes the apps’ files, your backend asks a Mariner server for the apps’ HTML while it makes the page, and in the browser the apps take the HTML over.">
  <WayStrip :way="5" />
</Diagram>

Start the Mariner server beside your backend, over a build of your apps:

```bash
SAIL_RENDER_SECRET=… sail serve --render --rootBase cdn --render-origin https://cdn.example.com
```

Then ask it for the apps of a page:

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

The same server gives the browser the apps' files, so the HTML and the code that takes it over are always of one release.

There are two endpoints. With this one you place each island's HTML yourself. With the [page endpoint](#a-whole-page-the-page-endpoint) you send the finished page and get it back with the HTML in it, which is less work when your backend can hold a page before it goes out.

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

## What the Backend Does

1. **Send every island of the page in one call**, with the visitor's request: the page's full `url` and the headers Mariner and your apps read.

   | Header                          | Why                                                                                    |
   | ------------------------------- | -------------------------------------------------------------------------------------- |
   | `cookie`                        | Chooses the visitor's side of a [canary](./releases#canary), and an override's release |
   | `mariner-release`               | An [override](./releases#overrides), with `--overrides`                                |
   | `accept-language`, `user-agent` | What your apps render by                                                               |
   | `x-forwarded-proto`             | `https`, when the URL you send is not https but the visitor's connection was           |

   Leave out what the apps have no business reading, such as `authorization`.

2. **Put `head` before the page's `</head>`**, once. It has each app's CSS file, its cargo (the browser reads it instead of running the cargo again), its Lighthouse state, then the head tags the apps gave. The tags carry the `nonce` you sent: the page's CSP nonce.

3. **Write each island** as `<mariner-island id name props>` with its `attributes` (`src`, and `ssr` with the HTML) and its `html` inside. An island without `html` keeps the fallback you would have written anyway, and its app starts in the browser. `error` says why.

4. **Send `cacheControl`** as the page's `Cache-Control`, and each of `cookies` as a `Set-Cookie`. A visitor's first page view under a canary draws their seed there, and the next one must send it back.

The JSON is `renderIslands`' input and result. Every field and status code is in the [Server API](/api/server/endpoints#the-render-endpoint).

## The Secret and the Origin

The endpoint is for your servers, not the browser: it sends no CORS headers. Set `SAIL_RENDER_SECRET` and send it as `Authorization: Bearer …`. It is read from the environment only, never from a flag. Without it whoever reaches the server can call the endpoint, and `sail serve` warns at start.

`--render-origin` is the origin the browser loads the build from. It goes into the islands' `src`, the CSS links and the apps' asset URLs. Without it the URLs are root-relative, for a page on the same origin as `sail serve`.

## Timeouts and Fallbacks

Your page must go out whatever happens to Mariner:

- **One app fails.** It throws, it has no `ssr`, or the build does not have it. Only its own island comes back without `html`, and the call answers `200` with the others.
- **A render takes too long.** A call takes at most `--render-timeout` (3000 ms by default). The islands not rendered by then come back without `html`, with `src` still pinned and the cargo still embedded, so they start in the browser with the release and data the page view chose.
- **The call itself fails**: the server is down, or it answers a `4xx` or a `5xx`. Send the page with the fallbacks. Every island still starts in the browser, only later.

Give your HTTP client a timeout a little above the render timeout.

## A Whole Page: The Page Endpoint

A backend that has its page in hand once the template ran, in a middleware for example, can post the whole page instead: `POST /{rootBase}/_mariner/page`, at the same server and with the same secret. Your templates write only the island tags, with `ssr`. Mariner renders the islands, puts everything in its place and gives the page back.

Post the page's bytes as they are, with the visitor's URL as a header, and copy what comes back to the visitor as it arrives:

```bash
curl -N -X POST http://mariner.internal:3000/cdn/_mariner/page \
  -H "Authorization: Bearer $SAIL_RENDER_SECRET" -H 'Content-Type: text/html; charset=utf-8' \
  -H 'Mariner-Url: https://www.example.com/shop' -H 'Mariner-Page-Cache-Control: private, max-age=60' \
  -H 'Mariner-Stream: in-order' -H 'Cookie: mariner_seed=…' \
  --data-binary '<!doctype html><html><head><title>Shop</title></head><body><mariner-island ssr name="catalog" props="{}">Loading…</mariner-island></body></html>'
```

The answer is the page itself, with its `Cache-Control`, `Vary` and `Set-Cookie` as the answer's headers. With `Mariner-Stream: in-order` or `any-order` it comes [streamed](./ssr-streaming), as the [proxy](./proxy) streams a page.

Until the answer's first byte, a failure leaves you the page you made: send it without `ssr` on its islands. After the first byte, the answer is the page.

This is called the **pipe**, and the packages use it. The headers and what the answer carries: [the pipe in the Server API](/api/server/endpoints#the-pipe). There is also [a JSON form](#the-page-endpoint-s-json-form).

## The Endpoint in `sail dev`

`sail dev` answers both endpoints too, so your helper works against it while you develop. Point it at the dev server, and the pages your backend renders run the apps from their sources, with HMR:

```bash
sail dev --rootBase cdn
curl -X POST http://localhost:3000/cdn/_mariner/render -H 'Content-Type: application/json' \
  -d '{ "islands": [{ "app": "catalog", "id": "catalog-1" }], "request": { "url": "http://localhost:8000/shop" } }'
```

The JSON is the same in and out. Its ready lines mark the `ssr` apps and name the endpoint (`_render   POST /cdn/_mariner/render`). Two things to set up:

- **The page loads `sail dev`'s `importmap.js` first**, as any page running dev apps does ([the dev import map](./dev-server#the-dev-import-map)).
- **No secret is needed.** `sail dev` reads no `SAIL_RENDER_SECRET` and ignores an `Authorization` header, so your production settings work as they are. Keep the dev server off networks you do not trust.

What else differs: [What `sail dev` Answers](#what-sail-dev-answers).

## Advanced

### One Call per Island: The Context

A backend that renders its template top to bottom may ask for each island where it meets it, rather than collecting them first. Send each call's `context` with the next one of the same page view. What the calls before decided is kept: the releases, the cargo values and each app's Lighthouse state. No cargo runs twice, and no app changes to the other side of a canary.

`head` then has only the apps new to the page view, and the Lighthouse state that changed. Collect the heads and put them all before `</head>`, or [stream the page](./ssr-streaming).

The token is opaque and belongs to one page view: never reuse it for another visitor's page. One it cannot read is ignored, and the call chooses afresh.

### One Call per Microfrontend

Each microfrontend renders as if it were alone on the page. So a page view's islands may go in one call per app, in parallel, to any instance of the service: the page is the same as with one call for the page. One call per page stays the simpler default.

**The same seed in every call.** For a visitor without a `mariner_seed` cookie, draw one per page view and send it as `seed` in each call. It is up to 64 of `A-Z a-z 0-9 _ -`; Mariner draws 12 random bytes as base64url. A canary uses it in place of a seed of its own, so every app is split with one seed. A call whose canary used it returns its `Set-Cookie`, identical in each such call: set it once. A call with no canary on returns no cookie, and a request with a seed (its cookie) ignores the field.

**The heads in the page's app order.** Each call's `head` is its app's part: the CSS link, the cargo, the Lighthouse and Pinia state, then the renders' head tags. Join them in the order the apps' first islands have on the page, skipping empty ones, with a newline between. They are then byte for byte the `head` one call gives.

**The strictest `cacheControl`**: `no-store` when any call says so. Set the cookies once by name.

**The next call** sends every call's `context` as an array: `"context": ["eyJ2Ijox…", "eyJ2Ijox…"]`. The service merges them (their releases, cargo and state; the apps they list; the first seed) and returns one token for all.

### What the Page Endpoint Does With a Page

It is answered wherever the render endpoint is: `sail serve --render`, the handler's `render`, the Nitro module's `render` and `sail dev`. Mariner renders the page exactly as [the proxy](./proxy) renders a buffered page:

- the islands written with `ssr` are rendered in one call, each answer in its place
- the head part goes before `</head>`
- the page's cargo scripts are taken as the call's [cargo](./ssr-cargo)
- the page's CSP nonce goes on what Mariner adds

So the backend writes only the island tags, and any cargo scripts, and sends what comes back.

The packages in `integrations/` (Go, Python, Ruby, Java, .NET, Elixir, Rust) do all of it in a middleware, through the pipe by default. With `MARINER_PAGE_FORM=json` they use the JSON form ([the packages' side](/api/server/endpoints#the-packages-side)). The [Laravel package](./laravel#the-pipe-form) pipes the page with `MARINER_PAGE_FORM=pipe`. By default it places the islands itself through the render endpoint.

### The Page Endpoint's JSON Form

With `Content-Type: application/json` the page goes as a field, and the answer is data. Choose it when you want each island's result, or when something between your backend and Mariner refuses HTML request bodies. It is always buffered, with one call per page view.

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

1. Send `html`.
2. Set `headers['cache-control']` as the page's `Cache-Control`, and add `headers.vary`'s names to its `Vary`.
3. Append each of `cookies` as a `Set-Cookie`.
4. Log the `islands` that have an `error`. They mount in the browser.

When the call fails, send the page as it was without `ssr` on its islands. The fields and status codes are in [the Server API](/api/server/endpoints#the-page-endpoint).

### A Render That Never Ends

The timeout stops the waiting, not the render. JavaScript cannot be interrupted, so a render that never ends (a loop that does not stop, a regular expression that backtracks for ever) holds its thread. In the process's own thread that is the whole server. With [render threads](./ssr-production#render-threads) it is one thread, which is stopped and replaced.

### A Node Backend

A Node backend renders in its own process instead, with no call over HTTP:

- [`mariner-fe/express`](./express): a middleware doing what the page endpoint does, over `createMarinerRenderer`. It streams the page in order or in any order too.
- [`mariner-fe/next`](./next): a Next.js app renders its islands in its Server Components, with `<MarinerIsland>` over `createMarinerRenderer`, streamed through Suspense.
- [`mariner-fe/nuxt`](./nuxt): a module whose `<MarinerIsland>` renders through `useAsyncData` and writes its head part with `useHead`.
- [Your own server](./ssr-your-server).

Next and Nuxt render over HTTP too, with this endpoint in place of the renderer (`url`, `MARINER_RENDER_URL`): the same components, Next's edge runtime and Nuxt's edge presets included.

### What `sail dev` Answers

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

- **The apps' sources** are rendered, each through its own Vite dev server's SSR environment, as [the preview pages](./ssr-apps#in-the-dev-preview-pages) render them. An edit renders anew on the next call.
- **No releases.** Each island's `src` is the app's dev `navigator.js` (no pinning, no `?mariner_cargo=page`), and no island has a `release`. So there is no canary and no override either, and the answer is always `no-store` with no cookies.
- **The CSS** in the head part is linked from the app's Vite server: the CSS modules the render imported, marked `data-mariner-dev`. Once the app's first island mounted, `importmap.js` removes those links, and its styles are then Vite's own `<style>`s, which CSS HMR updates. A build's CSS file link (no `data-mariner-dev`) is never removed.
- **It always renders.** `sail dev --no-ssr` and a page's `?ssr=0` are the preview pages' switches, not the endpoint's.
- **A call takes at most 5 seconds.** An app that is not running, one without `ssr: true` in its `mariner.config` and one whose render fails get `error` and keep their fallback. When the app runs they have their `src` and mount in the browser.

**Cargo and state.** The `context` carries the cargo values and each app's Lighthouse state. A call with it runs no cargo for the apps it lists and leaves their head part out, as in production. A call's `cargo` ([from the backend](./ssr-cargo)) wins over both. An app's mode is its `mariner.config`'s `cargo.mode` (else `build`, as `sail build` without `--cargo`), so set it there for an app the command line makes `runtime` or `inline`, or dev refuses its value. A `page` app given none gets the context's, else a run of its sample `cargo.ts`, else `null`. Lighthouse works as on a server: each app's graph per page view, its state script in the head, and the beacons the running apps' sources define with a literal `initial` read as the import map notes them.

**The checks and answers** are `sail serve --render`'s: `405` with `Allow: POST` for another method, `413` past 2 MiB, and `400` for a body that is not JSON, more than 64 islands or input it cannot take. There are no CORS headers.

**[The page endpoint](#a-whole-page-the-page-endpoint)** is answered alike, at `POST /{rootBase}/_mariner/page`: a page posted whole (as JSON or piped, streamed too), its islands rendered from the sources with the dev URLs and links above, no secret, at most 5 seconds, no seed cookie.

**`next dev` and `nuxt dev` find it by themselves.** Each `sail dev` notes its origin, root base and working directory in a file of the user's temp dir (`mariner-dev-{uid}/{pid}.json`, removed when it stops). [`mariner-fe/next`](./next#in-development) and [`mariner-fe/nuxt`](./nuxt#in-development) in development render through the one with their `rootBase` when their options name one, else the one nearest their own directory. The page's runtime is then `importmap.js?island`: the map, the preambles, then the island runtime.
