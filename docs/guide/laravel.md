# Laravel

::: warning Experimental
The Laravel package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Laravel 13 (PHP 8.6, Orchestra Testbench 11) and declares Laravel 12 and 13, PHP 8.3 and later.
:::

`mariner-fe/laravel` puts server-rendered Mariner islands in Laravel pages. A Blade view writes the islands, and a middleware sends them all to Mariner's [render service](./server-rendering#the-render-service-over-http) in one call. The page then goes out with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When the service is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

```blade
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  @mariner('catalog', ['category' => $category], ['id' => 'catalog-1'])
</body>
```

```html
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
  <link rel="stylesheet" href="https://cdn.example.com/cdn/catalog/style-Vb2kq0sT.css" data-mariner-css="catalog" />
  <script type="application/json" data-mariner="cargo" data-app="catalog">
    {…}
  </script>
</head>
<body>
  <mariner-island name="catalog" ssr id="catalog-1" props='{"category":"boots"}' src="…/catalog/navigator-Hk3xQ9aB.js">
    <ul class="products">
      …
    </ul>
  </mariner-island>
</body>
```

## What you need

- PHP 8.3 or later, Laravel 12 or 13.
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), served by `sail serve --render` (the endpoint, `POST /{rootBase}/_mariner/render`), with `SAIL_RENDER_SECRET` set. Laravel calls it from the server, so it can be on an internal address. `--render-origin` is the origin the browser loads the build from.
- The island runtime on the page (`mariner-island.js` from the build, [Islands](./islands)).

## Install

The package lives in the Mariner repository, in `integrations/laravel/`, and is not on Packagist yet. Until it is, install it from a checkout with a path repository:

```json
{
  "repositories": [{ "type": "path", "url": "../mariner/integrations/laravel" }]
}
```

```bash
composer require mariner-fe/laravel:@dev
```

Laravel discovers its service provider (`Mariner\Laravel\MarinerServiceProvider`) and the `Mariner` facade.

## Configuration

```ini
# .env
MARINER_RENDER_URL=http://mariner.internal:3000/cdn/_mariner/render
MARINER_RENDER_SECRET=…        # the server's SAIL_RENDER_SECRET
MARINER_RENDER_TIMEOUT=1.5     # seconds, the default
MARINER_BASE=/shop             # the page base of apps with routes, when the page has one
MARINER_CALLS=page             # page: one call per page view, the default; app: one per microfrontend
MARINER_STREAM=false           # true (in any order) or in-order: streamed mode on every route with the middleware
MARINER_STREAM_HEAD_WAIT=1     # seconds a streamed page waits for each app's stylesheet and module, the default
MARINER_PROXY=false            # true: Mariner stands in front of the site and renders the islands (proxy mode)
MARINER_PAGE_FORM=render       # render: the render calls, the default; pipe: the page through Mariner's page endpoint
MARINER_REUSE_CONNECTIONS=true # PHP 8.5+: keep the connections to the service open across requests, the default
MARINER_RENDER_SOCKET=         # a Unix socket of this host Mariner listens on (sail serve --socket): every call goes there
```

| Key                 | From                        | Default                                                      | What it is                                                                                                      |
| ------------------- | --------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `url`               | `MARINER_RENDER_URL`        | none                                                         | The endpoint's whole URL. With none, nothing is asked and the islands mount in the browser                      |
| `secret`            | `MARINER_RENDER_SECRET`     | none                                                         | Sent as `Authorization: Bearer …`                                                                               |
| `timeout`           | `MARINER_RENDER_TIMEOUT`    | `1.5`                                                        | Seconds one call may take, connecting included                                                                  |
| `base`              | `MARINER_BASE`              | none                                                         | The page base for apps with routes ([below](#apps-with-routes))                                                 |
| `calls`             | `MARINER_CALLS`             | `page`                                                       | `page`: one call per page view; `app`: one per microfrontend ([below](#one-call-per-microfrontend))             |
| `stream`            | `MARINER_STREAM`            | `false`                                                      | Streamed mode on every route with the middleware: `true` in any order, `in-order` ([below](#streamed-mode))     |
| `stream_head_wait`  | `MARINER_STREAM_HEAD_WAIT`  | `1`                                                          | Seconds a streamed page waits for the [early head](#the-early-head) before going on                             |
| `proxy`             | `MARINER_PROXY`             | `false`                                                      | [Proxy mode](#proxy-mode) on every request, not only those Mariner sends                                        |
| `island_redirects`  | `MARINER_ISLAND_REDIRECTS`  | `false`                                                      | `true`: an island that redirected while rendering makes the page a `302` ([below](#an-island-s-redirect))       |
| `form`              | `MARINER_PAGE_FORM`         | `render`                                                     | `render`: the render calls; `pipe`: the page posted to the page endpoint ([below](#the-pipe-form))              |
| `reuse_connections` | `MARINER_REUSE_CONNECTIONS` | `true`                                                       | PHP 8.5+: the calls reuse the PHP process's connections to the service ([below](#connections-to-the-service))   |
| `socket`            | `MARINER_RENDER_SOCKET`     | none                                                         | A Unix domain socket every call connects to, in place of the URL's host and port ([below](#over-a-unix-socket)) |
| `forward_headers`   |                             | `cookie`, `mariner-release`, `accept-language`, `user-agent` | The page request's headers sent along ([below](#what-is-forwarded))                                             |
| `forward_cookies`   |                             | `null`                                                       | The cookies of the forwarded `Cookie` header: `null` all of them, or a list of names                            |

To change the lists, publish the file: `php artisan vendor:publish --tag=mariner-config` writes `config/mariner.php`.

Keep `sail serve --render-timeout` (milliseconds, 3000 by default) below `MARINER_RENDER_TIMEOUT`, for example `--render-timeout 1000` with the default 1.5 seconds. Then a slow app fails its own island inside the service, and the service still answers with the others. If Laravel's timeout comes first, the whole call fails and every island of the page mounts in the browser.

## The middleware

The service provider registers the middleware as `mariner`. Put it on the routes whose pages have server-rendered islands:

```php
Route::get('/shop', ShopController::class)->middleware('mariner');
```

Or run it for every web page (each response without `<mariner-island` costs one string search):

```php
// bootstrap/app.php
->withMiddleware(function (Middleware $middleware) {
    $middleware->appendToGroup('web', \Mariner\Laravel\Http\Middleware\RenderIslands::class);
})
```

For a `200` HTML response that is neither streamed nor a file (and not a `HEAD` request), it:

1. Finds the page's `<mariner-island … ssr …>…</mariner-island>` islands. The attributes may come in any order, quoted either way or not at all, and character references in them are decoded. It skips comments, scripts, styles, textareas and attribute values. Islands without `ssr` are left alone, and so are islands the [inline helper](#streamed-responses-the-inline-helper) already rendered.
2. Reads each island's props as the browser does: the `props` attribute, else the `<script type="application/json">` that `props-from` names, else the island's first direct `<script type="application/json">` child (a `data-mariner="cargo"` script is not props). An island whose props are not a JSON object is not sent: it loses `ssr` and mounts in the browser, with one warning in the log.
3. Sends them all in one `POST` (or one per app, [below](#one-call-per-microfrontend)): `islands: [{ app, props, id }]` (`id` when the island has one, so `useId` matches in the browser), `request: { url, headers }`, `nonce` ([below](#csp-nonce)), and for a visitor without a `mariner_seed` cookie a `seed` drawn once per page view. When the page view rendered islands inline before, it also sends their `context`, so every island of the page renders with the same releases and cargo.
4. Puts the answer in:
   - Each island's `html` replaces its content. A props script child is kept before it.
   - Each island's `attributes` are set: `src` (the pinned release) is added or replaced, and `ssr` stays only when the island got HTML. An island the service could not render keeps its fallback, loses `ssr` and mounts in the browser with the pinned `src`. Its `error` goes to the log.
   - `head` goes before `</head>`. A page without one gets it after `<body …>`, or else before the first island.
   - Each of `cookies` becomes a `Set-Cookie`. The canary seed (`mariner_seed`, a functional cookie: it keeps a visitor on one side of a canary, and is set only when a canary used it) and the override cookie (`mariner_release`) are not encrypted by Laravel: the provider adds them to `EncryptCookies::except()`.
   - `cacheControl: "no-store"` makes the page `Cache-Control: no-store, private`. See [Caching](#caching).

The response's `Content-Length` is dropped, since the body changed. A Laravel response keeps its `original` view, so `assertViewIs` and `assertViewHas` still work in your tests.

### One call per microfrontend

With `MARINER_CALLS=app`, the middleware groups the page's islands by app and sends one call per app, in parallel (`Http::pool()`), so a load balancer can spread them over instances of the service. The page is the one a single call gives: each island in place, the head parts in the order of the apps' first islands, `no-store` when any call says so, each cookie once. Every call sends the page view's seed, so a canary splits every app with it; the seed's cookie is set when a call returns it. A call that fails leaves only its app's islands to the browser (one warning naming the app); a later inline call sends every call's `context`. The page waits for the slowest call: within `MARINER_RENDER_TIMEOUT`, as one call does. [Streamed mode](#streamed-mode) does not wait.

### Streamed mode

In streamed mode the page goes out before its islands have rendered: the first byte waits for no app, and each app's HTML follows as its render finishes. Two orders, from the same calls (the [trade-offs](./server-rendering#streamed-pages) in the Server Rendering guide):

- **In any order** (`stream`): the whole page at once, each island showing its fallback, then each app's HTML before `</body>` as it arrives, which the island runtime swaps in. A slow app holds only its own islands. For dashboards and pages of independent widgets, or a slow app below the fold.
- **In order** (`in-order`): the page top to bottom, each island written in its place once its app's HTML came. The HTML is where it belongs as the browser parses it, visible without JavaScript (crawlers), and no fallback shows for an island that rendered. A slow app holds everything after its island. For content pages whose islands near the top are fast, and for SEO.

Turn it on for a route with the parameter `stream` or `in-order`, or for every route with `MARINER_STREAM=true` (in any order) or `MARINER_STREAM=in-order`. A route's parameter wins: `buffered` turns streaming off, `stream` and `in-order` pick the order. The parameters combine with a page base: `mariner:/shop,in-order`.

```php
Route::get('/shop', ShopController::class)->middleware('mariner:stream');
Route::get('/guides/{slug}', GuideController::class)->middleware('mariner:in-order');
```

For a `200` HTML page with `ssr` islands, the middleware returns a `StreamedResponse` with the page's headers and:

1. **Headers, before any app renders:** `Cache-Control: no-store, private` and `X-Accel-Buffering: no`. For a visitor without one, it also sets the `mariner_seed` cookie with the seed every call sends. The page's cookies and cache control can't wait for the answers, which come after the headers, so the seed cookie goes to every new visitor, canary or not. It is a functional cookie.
2. **The calls, all at once:** one, whose answer streams ([NDJSON](./server-rendering#one-call-streamed-ndjson)), or with `MARINER_CALLS=app` one per app. They run together on one curl multi handle, each answer read as it arrives. Every island needs an `id`: one without gets `mariner-1`, `mariner-2` and so on, skipping the page's own ids. Two islands with the same `id` can't both stream: the second is left to the browser, with a warning.
3. **The page up to `</head>`**, flushed, then the [early head](#the-early-head) there: each app's stylesheet and module.
4. **The islands:**
   - **In any order:** the page up to its last `</body>`, each `ssr` island as a `stream` island that shows its fallback. Then each app's result as it arrives: its `markup`, written and flushed. The island runtime moves the app's cargo and state into `<head>`, puts the HTML in and hydrates it ([Streamed Results](./islands#streamed-results-stream)).
   - **In order:** the page in segments. At each island, in page order, the middleware waits for its app's result, then writes and flushes the island in its place: the app's head part (cargo, state) before its first island, the island with the result's attributes (`src`, `ssr`) and its server HTML (a props script child kept before it), and a bare `<mariner-swap hidden>` after it, which begins it at once and then leaves the page (`hidden`: no place in the page's layout, a grid of islands included). A result that came before its turn waits for it. No `stream` attribute. The calls say `inOrder`, so a React island's HTML comes in parts: its shell first (it hydrates), then each Suspense part written after its marker as it resolves, and what follows the island once its last part came ([React's HTML in parts](./server-rendering#react-s-html-in-parts)).
5. **The rest of the page:** `</body></html>`.

An island streamed in order, as the browser gets it:

```html
<!-- before catalog's first island only: its head part (cargo, state) -->
<template data-mariner-result="catalog">…cargo, Lighthouse state…</template><mariner-swap hidden></mariner-swap>
<!-- the island in its place: the result's attributes and its server HTML -->
<mariner-island name="catalog" ssr id="catalog-1" src="https://cdn.example.com/cdn/catalog/navigator-3fa94c1e.js"
  >…HTML…</mariner-island
>
<!-- a bare marker: the island is complete and begins (hydrates) at once -->
<mariner-swap hidden></mariner-swap>
```

Load the island runtime with `async`, in either order. A module without it runs only after the whole document is parsed, which on a streamed page is when the last result arrives:

```blade
<script type="module" async src="https://cdn.example.com/cdn/mariner-island.js"></script>
```

#### The early head

Each call's first line, sent before any app renders, names each of its apps' stylesheet and module: `<link rel="stylesheet" data-mariner-css>` (the chosen release's CSS file) and `<link rel="modulepreload">` of exactly the island's pinned `src`. The middleware flushes the top of the page, waits for it (with `MARINER_CALLS=app`, for every call's, written in the apps' first-island order), and writes it before `</head>`. So the browser fetches each app's CSS and code while the service renders, and a stylesheet in `<head>` holds the page's rendering until it loads: no HTML shows unstyled. The app results then carry no stylesheet.

The service needs only the releases to give it, so it comes in milliseconds. The wait is bounded by `MARINER_STREAM_HEAD_WAIT` (1 second by default): past it the page goes on, and the early head is written where the page is when it comes, still before the results that need it. `sail dev`'s endpoint gives it once the apps' navigators are imported, which can take seconds for the first page after a start.

**When something fails:**

- **A call fails, times out or stops before its end line:** in any order, its apps that sent nothing stay `stream` islands, and the island runtime mounts them over their fallbacks when the document ends, right after. In order, each of their islands is written with its fallback and without `ssr`, and mounts at its marker. One warning names the apps. The results that arrived stay.
- **An app's render fails or times out in the service:** its island keeps its fallback and mounts with the pinned `src` (in order: written with its fallback, without `ssr`). Its `error` goes to the log.
- **The service can't be reached:** the page is its fallbacks, mounted in the browser.
- **PHP compresses its output** (`zlib.output_compression`, `ob_gzhandler`): the page renders buffered instead, with a warning.
- **The service sets a cookie other than the seed:** it's logged, since the headers are gone.

`Mariner::island()` in the view still renders while the view is built, before the first byte. Use `@mariner` for the islands that should stream.

**What streaming needs on the way to the browser:**

- **`zlib.output_compression` off**, as above.
- **`output_buffering`** may stay on. The middleware flushes PHP's buffer after each part, as `response()->eventStream()` does. A buffer the app opens itself holds the page back until it closes. Under PHPUnit it doesn't flush, so `streamedContent()` reads the whole page.
- **nginx:** `fastcgi_buffering` and `proxy_buffering` give way to the response's `X-Accel-Buffering: no`, unless `fastcgi_ignore_headers` or `proxy_ignore_headers` lists it. Its `gzip` may stay on: it compresses a streamed page part by part, each part flushed as it comes.
- **Octane with FrankenPHP:** streams as it is. Octane's Caddyfile compresses responses (`encode zstd br gzip`), but a streamed page goes out uncompressed: its first part is flushed before Caddy's 512-byte minimum, so Caddy leaves it as it is. Pages Laravel sends whole are still compressed.
- **Other proxies, CDNs and compression in front of PHP** must pass chunks through. Check with `curl --no-buffer`: the page should print before the islands' results.

**Verified and not:**

- **Verified, in the package's tests:** PHP's built-in server (`php -S`) with `output_buffering=4096`, where each flushed part reaches the client on its own. Against a stand-in endpoint whose apps finish at 200, 400 and 600 ms: in any order, the top of the page at 0 ms, the early head and the rest of the page at 4 to 17 ms, the results at 211, 411 and 614 ms with one call (206, 406 and 605 ms with one call per app). In order, with the islands fast (200 ms), slow (600 ms) and mid (400 ms) in that order: the page up to the first island at 5 ms, fast at 205 ms, slow and mid together at 606 ms. An early head 300 ms late with a 100 ms wait: the page went on at 105 ms, the stylesheets at 305 ms.
- **Verified as production serves pages:** nginx (gzip on) in front of PHP-FPM, and Laravel Octane with FrankenPHP through Octane's own command and Caddyfile. Both orders, with and without `Accept-Encoding: gzip`, against the same stand-in endpoint. In any order, the page came at 5 to 20 ms and the results at about 210, 410 and 610 ms. In order, fast came at about 210 ms, then slow and mid together at about 610 ms. Under Octane's long-lived workers, each new visitor got a seed of its own and a returning one got none. Mariner's repository runs these checks in CI (`laravel-stack.integration.test.ts`, over its bench's PHP stack).
- **Not verified:** Octane with Swoole or RoadRunner, Apache, and the proxies and CDNs in front of your server. Check them with `curl --no-buffer` before relying on them.

### The pipe form

The middleware speaks to Mariner in two forms, chosen with `MARINER_PAGE_FORM` (`mariner.form`):

- **`render`** (the default): what this page describes so far. The middleware sends the islands to the render endpoint as JSON and places the answers in the page itself: one call or one per app, buffered or streamed.
- **`pipe`**: the middleware posts the finished page as it is to the [page endpoint](./server-rendering#a-whole-page-the-page-endpoint) (`POST /{rootBase}/_mariner/page`, the sibling of `MARINER_RENDER_URL`) and sends Mariner's answer, the page with its islands rendered, to the browser as it arrives. This is the form the other backends' packages use ([the pipe](/api/server#the-pipe)).

```ini
MARINER_RENDER_URL=http://mariner.internal:3000/cdn/_mariner/render   # the pipe posts to …/cdn/_mariner/page
MARINER_PAGE_FORM=pipe
```

**What it sends.** The page goes as [proxy mode](#proxy-mode) makes it: its `ssr` islands as Blade wrote them, and a cargo script before `</head>` for each app given [`Mariner::cargo()`](#cargo-from-the-backend), which Mariner reads as the page view's cargo. The rest goes in the call's headers:

| Header                                                            | What it is                                                                                                                                                                                        |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Authorization`                                                   | `Bearer` and `MARINER_RENDER_SECRET`, as every call                                                                                                                                               |
| `Mariner-Url`                                                     | The page's full URL (`$request->fullUrl()`)                                                                                                                                                       |
| the forwarded headers                                             | `forward_headers` and `forward_cookies`, as for the render calls ([What is forwarded](#what-is-forwarded)); no `User-Agent` but the visitor's                                                     |
| `Mariner-Page-Cache-Control`, `-Content-Security-Policy`, `-Vary` | The page's `Cache-Control`, `Content-Security-Policy` and `Vary`, when it has them. Without a policy header, Laravel's Vite nonce goes as `script-src 'nonce-…'`, so what Mariner adds carries it |
| `Mariner-Base`                                                    | The route's base, else `MARINER_BASE`, checked as for the render calls                                                                                                                            |
| `Mariner-Stream`                                                  | `buffered`, `in-order` or `any-order`: the route's parameter (`mariner:stream`, `mariner:in-order`, `mariner:buffered`), else `MARINER_STREAM`                                                    |

**What comes back.** Buffered, the middleware reads the answer whole and makes it the response's content: the page's headers and cookies stay, `Cache-Control` is the answer's (the strictest of the page's and the render's), `Vary` gets the names it lacks, and each of the answer's cookies is added. Streamed (`in-order` or `any-order`), it returns a `StreamedResponse` with the page's headers, `Cache-Control: no-store, private`, `X-Accel-Buffering: no` and the seed cookie Mariner sets for a visitor without one, and writes and flushes each part of the answer as it arrives, on one curl multi handle it ticks itself. Mariner places the islands: [in order](#streamed-mode), each island in its place once its app rendered, and in any order the page at once and each app's result before `</body>`. Islands Mariner could not render keep their fallbacks and mount in the browser; buffered, the answer's `Mariner-Island-Errors` header names them and the middleware logs one warning, streamed they are in Mariner's log. A buffered answer also names where an island redirected (`Mariner-Island-Redirect`), for the page's own [redirect](#an-island-s-redirect). PHP compressing its output makes a streamed route buffered, as in the render form.

**Its timeout and failures.** `MARINER_RENDER_TIMEOUT` is the deadline for the answer's first byte: connecting, sending the page and Mariner's render (buffered) or its first part (streamed, which leaves before any island renders). After it nothing bounds the answer but Mariner's own `--render-timeout`, which bounds each render. Until the first byte, any failure (no connection, the timeout, a status other than `200`, an answer that is not a page, an empty one) sends the page as it was posted, its islands without `ssr` and its cargo scripts in, with one warning: the islands mount in the browser. So does a buffered answer that breaks off, since nothing has gone out yet. A streamed answer that breaks off after its first byte can't be taken back: the page ends there, with one warning.

**What differs from the render form.**

- Streamed, the [early head](#the-early-head) (each app's stylesheet and module) is written before the app's first island, not in `<head>`: Mariner places it as its proxy does. `MARINER_STREAM_HEAD_WAIT` and `MARINER_CALLS` are the render form's; Mariner plans the pipe's renders itself.
- The page goes out once Laravel has made it whole and Mariner has answered its first part, so a streamed page's first byte comes a little later than the render form's, which flushes the top of the page before it calls (the [numbers](#choosing-a-form) below).
- Against `sail dev`, a streamed page gets no seed cookie: `sail dev` has no releases to choose, and in the pipe the seed is Mariner's (the render form's streamed pages draw their own).

**When the page keeps the render form.** With `MARINER_PAGE_FORM=pipe`, these pages still go through the render calls, as the rest of this page describes:

- a page whose view rendered an island with [`Mariner::island()`](#streamed-responses-the-inline-helper) before the middleware ran: those calls' `context` (releases, cargo) has no place in the pipe;
- a page whose `Content-Type` names a charset other than UTF-8: the page endpoint takes UTF-8 only.

A page without an `ssr` island makes no call in either form. [Proxy mode](#proxy-mode) makes no call either: Mariner in front renders the page.

#### Choosing a form

Measured on Mariner's bench (`pnpm bench:pairs laravel.front-{mode}.{page}.w1 laravel.pipe-{mode}.{page}.w1`: nginx and PHP-FPM, a static pool of 8 with OPcache, one `sail serve --render` worker; the bench's light page of three small islands at 200 views a second and its heavy page of two large ones at 15; Apple M5, December 2026). The pipe against the render calls, the mean change over the pairs with its 95% interval:

| Measure                  | Buffered, light   | In order, light  | Any order, light  | Buffered, heavy   | In order, heavy   | Any order, heavy  |
| ------------------------ | ----------------- | ---------------- | ----------------- | ----------------- | ----------------- | ----------------- |
| PHP's CPU per view       | −4.7% (−6.0…−3.4) | −6.7% (−11…−2.5) | −5.2% (−7.6…−2.8) | −7.7% (−12…−3.7)  | −17% (−31…−1.8)   | −18% (−24…−12)    |
| First byte, p50          | −2.1% (−3.5…−0.7) | +28% (+26…+30)   | +28% (+28…+28)    | −0.8% (−1.1…−0.5) | +37% (+5.9…+69)   | +31% (+21…+42)    |
| The whole view, p50      | −2.0% (−3.3…−0.8) | no clear change  | −4.4% (−5.9…−2.8) | −0.8% (−1.1…−0.5) | no clear change   | −3.0% (−4.9…−1.2) |
| PHP's peak memory        | no clear change   | no clear change  | no clear change   | no clear change   | −5.1% (−5.3…−4.9) | no clear change   |
| Mariner's CPU per view   | +60% (+46…+74)    | +85% (+44…+126)  | +78% (+68…+88)    | no clear change   | no clear change   | no clear change   |
| All three's CPU per view | +4.2% (+3.1…+5.4) | no clear change  | +7.0% (+4.8…+9.1) | −0.8% (−1.2…−0.3) | no clear change   | −2.2% (−4.3…−0.2) |

In absolute terms: PHP spends 0.1 to 0.2 ms less per light view and 0.3 to 0.9 ms less per heavy one (it builds and reads no JSON and places nothing), a streamed page's first byte comes 0.6 ms (light) to 1 ms (heavy) later, and on the light page Mariner spends 0.26 to 0.44 ms more per view, since it now reads, scans and sends the whole page. The p95s moved the same way where the interval was clear.

That is why `render` stays the default: the pipe is cheaper for PHP and its views end a little sooner, but a streamed page, whose point is its first byte, gets it later, and on a light page the stack as a whole spends more. Choose:

- **`pipe`** when PHP is what runs out first (PHP-FPM's children, a server's CPU) and Mariner has room, for buffered pages above all (every measure here is better or the same), and for pages with large islands, where PHP saves the most (−8 to −18%).
- **`render`** for streamed pages whose first byte matters, with `MARINER_CALLS=app` (the pipe is one call; Mariner plans its own renders), when the early head belongs in `<head>`, or when Mariner's CPU is what runs out first.

## The Blade directive

`@mariner(app, props, options)` writes an island for the middleware to render:

```blade
@mariner('catalog', $props, ['id' => 'catalog-1', 'loading' => 'visible'])
```

```html
<mariner-island name="catalog" ssr id="catalog-1" loading="visible" props='{"category":"boots"}'></mariner-island>
```

- **Props** are an array with keys, an object, or anything that encodes as a JSON object (a model, a collection with keys). `[]` becomes `{}`, `null` writes no `props`, and a list throws an `InvalidArgumentException`.
- **Options** are the tag's attributes: `id`, `loading` (`eager`, `visible`, `idle`), `timeout`, `class`, or any other. `true` writes the name alone, `false` and `null` write nothing. `'ssr' => false` leaves out `ssr`, so the island always renders in the browser.
- **`'client'`** says the same in one word: `@mariner('promo', $props, 'client')`, or with attributes `@mariner('promo', $props, ['client', 'id' => 'promo-1'])`. The island is left out of every render call and mounts in the browser: the island runtime imports the app's `navigator.js` and mounts it in the tag, as for any client-only island. Use it for an app built without `ssr: true`, or one that should not render on the server on this page. `'ssr'` is the default, written out. Any other mode throws an `InvalidArgumentException`.
- **Escaping** follows the [Islands guide](./islands#from-a-server-template) for an attribute. The props' JSON goes in single quotes, with `&`, `<`, `>` and `'` written as character references. The browser decodes them, so the island reads the same JSON: quotes, `</script>`, `&` and any Unicode text come through unchanged. The other attribute values are HTML-escaped. JSON keeps Unicode as it is (`é`, not `é`), except U+2028 and U+2029.

The island is empty: until the app's HTML is in it, there is nothing to show. To give it a fallback, write the tag by hand (`<mariner-island name="catalog" ssr>…</mariner-island>`); the middleware renders hand-written islands too. `Mariner::tag($app, $props, $options)` returns the same tag as an `HtmlString`.

## Streamed responses: the inline helper

The middleware cannot change a streamed response: it is written after the middleware has returned. For those, `Mariner::island()` renders one island where you call it, with one call to the service per island:

```php
use Mariner\Laravel\Facades\Mariner;

return response()->stream(function () use ($product) {
    echo view('shop.top');
    echo Mariner::island('catalog', ['category' => $product->category], ['id' => 'catalog-1']);
    echo Mariner::island('reviews', ['product' => $product->id], ['id' => 'reviews-1']);
    echo view('shop.bottom');
});
```

Each call returns the island's tag with the app's HTML in it, preceded by the head part this call gave: the app's CSS link and its cargo, the first time the page view has the app. The CSS link and the JSON script work in the body too. The island carries `data-mariner-rendered`, so the middleware leaves it alone.

The calls of one request share a page view: each sends the `context` the previous call returned, so every island renders the same releases with the same cargo, and each app's head part comes once. A failed call returns the island without `ssr` (it mounts in the browser) and logs one warning. Without a configured URL, or with `'client'` (`'ssr' => false`), nothing is asked.

**Cookies and caching of a streamed page.** A stream's headers go out before its body is written. So the cookies and `no-store` from calls made while streaming cannot reach the response. With the `mariner` middleware on the route, calls made _before_ the response is returned are applied to it, streamed or not:

```php
Route::get('/shop/{product}', function (Product $product) {
    $catalog = Mariner::island('catalog', ['category' => $product->category]); // before the stream

    return response()->stream(function () use ($catalog) {
        echo view('shop.top'), $catalog, view('shop.bottom');
    });
})->middleware('mariner');
```

Otherwise, set `Cache-Control: no-store` yourself on streamed pages with islands. The seed cookie needs nothing: for a visitor without one, the middleware draws the page view's seed when the route returns a streamed HTML page and sets its cookie on the response, and the calls made while streaming send that seed. So a new visitor stays on their side of a canary on the next page.

## Cargo from the backend

Your controller often has an app's data already: the signed-in user, their cart, the model the page is about. Give it to the app with `Mariner::cargo()` instead of a `cargo.ts` that fetches it again:

```php
use Mariner\Laravel\Facades\Mariner;

public function show(Product $product)
{
    Mariner::cargo('account', ['name' => auth()->user()->name, 'plan' => 'pro']);
    Mariner::cargo(['catalog' => $product->only('id', 'name', 'price'), 'reviews' => $product->reviews]);

    return view('shop.product', compact('product'));
}
```

It takes an app's name and its data, or the data of several apps by name (a list throws an `InvalidArgumentException`, and so does data that cannot be JSON). It is kept for the request: a later call replaces an app's value for the calls not made yet, and `null` is a value. Call it before the islands render: in the controller for the middleware, before `Mariner::island()` for a streamed response.

Every render call sends `cargo` with the values of the apps it has islands of: the one call of a page, each call per microfrontend, the streamed calls in both orders and `island()`'s. The service renders each app with its value in place of a run of its cargo, by the app's cargo mode ([Cargo from the backend](./server-rendering#cargo-from-the-backend)): an app in mode `page`, `runtime` or `inline` takes it (the answer is `no-store`, so the page is `no-store, private`); an app in mode `build`, or with no cargo, refuses it, and its islands mount in the browser with the data the app was built with (one warning). An app in mode `page` given nothing gets `null`.

**One script per app.** The app's browser code reads its value from a `<script type="application/json" data-mariner="cargo" data-app="…">` in the page. Every app given cargo gets exactly one: the answer's head part brings it when the app rendered; otherwise the middleware writes it, for the apps the page has no `ssr` island of too (a client-only island, an island with `'client'`) and when no render service is configured or the call failed:

- a buffered page: before `</head>` (else after `<body>`, else before the first island);
- a streamed page: before `</head>` for an app without `ssr` islands; for an app with some, by the end of the body when no line of its call brought it;
- `Mariner::island()`: before the island it returns, when the page view has no script for the app yet.

The scripts carry the page's CSP nonce ([CSP nonce](#csp-nonce)) and are escaped as the service writes them (`embeddedCargo`): the JSON's `<`, U+2028 and U+2029 as JSON escapes, so the text never ends the script, the app's name HTML-escaped. A script the middleware writes changes no `Cache-Control`: the page is yours, as any page your controller fills with the visitor's data.

**The data is in the page, in the clear.** Anyone who loads the page reads it, and so does every script on the page. Give an app only what its browser code may see: never a token, a secret or another visitor's data.

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Server rendering](./server-rendering#helm-on-the-server)) renders the route of the page's URL on the server. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls:

- `MARINER_BASE` (`mariner.base`) for every page;
- a middleware parameter for a group of routes, in place of it: `->middleware('mariner:/docs')`;
- a `base` option for one inline call: `Mariner::island('catalog', $props, ['base' => '/shop'])` (`''`: none). It is not written on the tag.

A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning. When the page sets no base for the browser, Helm takes the one the server rendered with.

### An island's redirect

An app's router may redirect while it renders on the server (a guard, a loader's `redirect()`). By default the island gets no HTML: it keeps its fallback, loses `ssr` and mounts in the browser, where the router redirects again. The page itself is answered as it is; the log gets one info line naming the app and the URL, not a warning. `RenderedIsland::$redirect` holds the URL for code calling `RenderClient` itself.

With `MARINER_ISLAND_REDIRECTS=true` (`mariner.island_redirects`) the page itself is the redirect: a `302` to where the island went, with `Cache-Control: no-store`, the page's cookies and the answer's, and no content. The first island of the page that redirected decides; a redirect to the page's own URL is none. It is for buffered pages, in both [forms](#the-pipe-form): a [streamed page](#streamed-mode), or one that writes islands with [`Mariner::island()`](#streamed-responses-the-inline-helper), has sent its status before its islands render, so there the island is left to the browser. In [proxy mode](#proxy-mode) the middleware passes the setting on, as the response header `Mariner-Island-Redirects: 1`, which a route can set for its own page (`1` or `0`).

## What is forwarded

Each call sends `request.url` (the page's full URL, `$request->fullUrl()`) and the headers in `forward_headers`:

| Header            | Why                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `cookie`          | The canary seed (`mariner_seed`) and the override cookie (`mariner_release`) choose each app's release |
| `mariner-release` | An override by header (`sail serve --overrides`)                                                       |
| `accept-language` | What the apps' `render()` may render by (its `request` has these headers)                              |
| `user-agent`      | The same                                                                                               |

The `Cookie` header is forwarded as the browser sent it, Laravel's session cookie included. To send only Mariner's cookies, set `'forward_cookies' => ['mariner_seed', 'mariner_release']`. The `Secure` flag of a drawn seed follows the URL's scheme: behind a proxy, configure Laravel's trusted proxies so the URL is `https`. Never add `authorization` to the list.

## Failures

These are the buffered page's in the render form; streamed mode's are in [Streamed mode](#streamed-mode), the pipe's in [The pipe form](#the-pipe-form). A timeout, a connection failure, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), a body that is not JSON, or an answer that does not match the islands sent: the page goes out with its content as it was, and one warning is logged. The only change is that its islands lose `ssr`. A browser would otherwise try to hydrate an island's fallback as if it were the app's HTML. Without `ssr`, each island mounts its app over the fallback, as without server rendering. The page sets no cookie and keeps its own `Cache-Control`.

Failures of single islands (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) are not failures of the call: those islands keep their fallbacks and mount in the browser with their pinned `src`. The others are rendered. One warning lists them. An island whose app redirected is no failure ([An island's redirect](#an-island-s-redirect)).

## CSP nonce

When the page has a Content Security Policy nonce through Laravel's Vite (`Vite::useCspNonce()`, usually in a middleware), the call sends it as `nonce`. The head part's `<link>` and `<script>` tags then carry it. Mariner's own scripts read the nonce from the page as described in [Content Security Policy](./csp), for example from `<meta property="csp-nonce" nonce="…">`.

## Caching

The middleware never makes a page more cacheable than it was. The service answers `cacheControl: "no-store"` when the page view depends on the visitor: an app with per-request cargo (`runtime`, `inline`) or cargo given with [`Mariner::cargo()`](#cargo-from-the-backend), a canary, or an override. The page then gets `Cache-Control: no-store, private`, since a cached copy would carry one visitor's cargo or canary side to others. With `no-cache`, the page's own `Cache-Control` stays as it is. A [streamed](#streamed-mode) page is always `no-store, private`: its headers go out before any answer.

A cached page stays consistent: each island's `src` pins the release that rendered it, so the browser loads the code that matches the HTML. Keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)). When the `cache.headers` middleware computes an `ETag`, list it before `mariner` (`->middleware(['cache.headers:etag', 'mariner'])`): the middleware listed first runs last on the response, so the `ETag` is computed from the rendered page.

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://laravel.internal --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the package renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the middleware and the helper change what they do:

- **The middleware** makes no call and does not stream. The page keeps its `ssr` islands as Blade wrote them, and gets the cargo scripts of [`Mariner::cargo()`](#cargo-from-the-backend) before `</head>`, which Mariner takes as the page view's cargo
- **The response** tells Mariner how to send the page, from the route's parameters and the config, unless it set them itself: `Mariner-Stream` (`buffered`, `in-order` or `any-order`), `Mariner-Base` (`mariner:/shop`, else `MARINER_BASE`) and, with `MARINER_ISLAND_REDIRECTS`, `Mariner-Island-Redirects: 1`. So `->middleware('mariner:/shop,in-order')` is streamed in order behind Mariner too
- **`Mariner::island()`** writes the island's tag with `ssr` and its fallback, after the app's cargo script when the page has none yet, for Mariner to render
- **No seed and no `no-store`**: Mariner draws the canary seed and decides the page's `Cache-Control`

`MARINER_RENDER_URL` may stay set: a request that did not come through Mariner (a health check, a test) still renders through the service.

In development, `sail dev --proxy` stands in front the same way, rendering the apps from their sources ([below](#mariner-in-front-in-development)).

## In production

### Connections to the service

On PHP 8.5 or later, the calls reuse their connections to the render service. Each PHP-FPM child keeps a persistent curl share (`curl_share_init_persistent`) with its connections, DNS lookups and TLS sessions for as long as it lives, and every call goes through it: the page's call, the calls per microfrontend and the streamed ones. A child connects on its first call (with `MARINER_CALLS=app`, once for each call it sends at the same time), then reuses the connection. A connection idle for more than 4 seconds is not reused, which keeps it under `sail serve`'s idle close (about 6 seconds), and a busy one is replaced after a minute, so a load balancer in front of several instances spreads the children again. A connection the service closed in the meantime (a restart, a deploy) does not fail the page: curl checks a kept connection before it uses it and sends the call again on a new one when a kept one closes before answering.

Without it (PHP before 8.5, or `MARINER_REUSE_CONNECTIONS=false`), every call opens a connection of its own. The system then keeps each closed connection's local port for a while (`TIME_WAIT`: 30 seconds on macOS, 60 on Linux), so at a few hundred calls a second the ports run out. The calls then wait for a port until `MARINER_RENDER_TIMEOUT`, PHP-FPM's children all wait with them, and the web server answers `502`. With `sail serve --workers`, each new connection also goes through the cluster's primary process, which costs the service CPU.

Measured on one machine with nginx, PHP-FPM (8 children) and `sail serve --render --workers 4`, on a page with three server-rendered apps:

|                                                             | Without reuse                    | With reuse (PHP 8.5+)           |
| ----------------------------------------------------------- | -------------------------------- | ------------------------------- |
| New connections per page view, one call per page            | 1                                | 0.007 (8 in all: one per child) |
| New connections per page view, `MARINER_CALLS=app`          | 3                                | 0.013 (24 in all)               |
| `sail serve`'s CPU per page view (one call; per app)        | 1.9 ms; 2.6 ms                   | 1.3 ms; 1.9 ms                  |
| 1,000 page views a second for 40 seconds, one call          | 38% `502` once the ports ran out | no error, no new connection     |
| 700 page views a second for 40 seconds, `MARINER_CALLS=app` | 63% `502` once the ports ran out | no error                        |

Before PHP 8.5, prefer one call per page (`MARINER_CALLS=page`, the default): it opens one connection per page view, where calls per app open one per app.

### Over a Unix socket

With Mariner on the same machine (the same VM, or one Kubernetes pod with the socket in a volume both containers mount), the calls can go over a Unix domain socket instead of TCP: start Mariner with `sail serve --render --socket /run/mariner/mariner.sock` and set the path ([Over a Unix socket](./server-rendering#over-a-unix-socket)):

```ini
MARINER_RENDER_URL=http://localhost/cdn/_mariner/render
MARINER_RENDER_SOCKET=/run/mariner/mariner.sock
MARINER_RENDER_SECRET=…
```

Every call goes to the socket (curl's `CURLOPT_UNIX_SOCKET_PATH`): the page's call, the calls per microfrontend, the streamed ones and the pipe. The URL keeps its path, and its host is only the `Host` header; an `https` URL is sent as `http` (the socket has no TLS), and no proxy from the environment applies (curl uses none for a socket). On PHP 8.5 the connections are kept in the same persistent share as above, apart from TCP's, with the same limits. A socket that is not there or that refuses is a failed call, as a closed port is: the islands mount in the browser, and the warning's context names the socket.

PHP-FPM's user needs write permission on the socket file: run it in the group of `sail serve`'s user (the socket is `660` by default, `--socket-mode`). A socket has no ports, so the `TIME_WAIT` exhaustion above cannot happen over one, even without the reuse.

The socket's buffers: PHP's curl has no way to set them (it exposes neither `CURLOPT_SOCKOPTFUNCTION` nor `CURLOPT_OPENSOCKETFUNCTION`), so PHP's end keeps the system's, 8 KiB each way on macOS, and the package has no setting for them. Mariner raises its own end ([`--socket-buffer`](/api/cli#unix-socket), 128 KiB by default where the system's are lower), which is enough: measured below, it takes away what the small buffers cost PHP. Linux's defaults (about 208 KiB) need neither.

It is not faster. Measured on macOS (PHP 8.6 with the share, PHP-FPM behind nginx, the render form, a heavy page), the socket changed neither the page's times nor Mariner's CPU, and PHP spent the same as over TCP (its instructions 0.4% fewer in order), with Mariner's end raised (the default). Without that, PHP spent 3.2% more CPU per view buffered and 6.1% more in order. Use it for the permissions and the ports.

### The autoloader

Install with Composer's optimized class map in production:

```bash
composer install --optimize-autoloader --no-dev
```

Laravel then finds its classes, this package's among them, without looking for their files. In Mariner's bench (the same nginx and PHP-FPM) it took about 27% off PHP's CPU per page view.

## In development

`sail dev` answers the same endpoint ([The endpoint in `sail dev`](./server-rendering#the-endpoint-in-sail-dev)). Point the package at it while you develop: your Laravel pages then render the apps from their sources, and an edit shows on the next page load.

```ini
# your local .env
MARINER_RENDER_URL=http://localhost:3000/cdn/_mariner/render
MARINER_RENDER_TIMEOUT=6       # sail dev takes up to 5 seconds, an app's first render the longest
```

In the layout, load `sail dev`'s `importmap.js` before the island runtime, as any page running dev apps does ([the dev import map](./dev-server#the-dev-import-map)). It removes an app's dev CSS links once the app has mounted, so that CSS HMR works, and it sets up React Fast Refresh:

```blade
@env('local')
  <script src="http://localhost:3000/cdn/importmap.js"></script>
  <script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
@else
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
@endenv
```

What changes against `sail dev`: each island's `src` is the app's dev `navigator.js` (no release is pinned), the answer is always `no-store` (the middleware marks the page so), and the secret is ignored, so the rest of your settings stay as they are.

### Mariner in front in development

`sail dev --proxy` puts the dev server in front of your Laravel app, as `sail serve --proxy` does in production ([Mariner in Front of the Site](./proxy#in-development-sail-dev-proxy)): open the dev server's port instead of Laravel's. Every path outside `/{rootBase}/` goes to Laravel with `Mariner-Proxy: 1`, so the package runs in [proxy mode](#proxy-mode) with no setting, and `sail dev` renders the islands through the apps' Vite servers, buffered or streamed as the route's `Mariner-Stream` says:

```bash
php artisan serve --port 8000
npx sail dev --proxy http://localhost:8000 --rootBase cdn --port 3000   # open http://localhost:3000
```

The page and `sail dev`'s files are then on one origin: load the dev import map and the island runtime root-relative, under the root base. Vite's client and HMR work on the page as on a preview page.

```blade
@env('local')
  <script src="/cdn/importmap.js"></script>
  <script type="module" async src="/cdn/mariner-island.js"></script>
@endenv
```

### The package's preview page

The repository has a Laravel page to try this with, no Laravel app needed: Orchestra Testbench's workbench in `integrations/laravel`. It renders the playground's `ssr` fleet (tides, logbook, buoy) through `sail dev` and gives buoy its cargo with `Mariner::cargo()`. Next to them, Harbor's `promo` is built without `ssr`: the middleware leaves its island out of every call, and the browser mounts it. To run it:

```bash
node packages/mariner/bin/index.mjs dev --all --port 3100   # from the repository's root
cd integrations/laravel && composer install && composer preview   # http://localhost:8090
```

`/` is buffered, `/stream` streamed in any order and `/in-order` in order; its form changes buoy's cargo, gives buoy its own `cargo.js` back, makes one call per app, or renders in the browser only. A table under the islands shows, per app, where its cargo came from: the script in the page or a request its code made, and whether its island hydrated. The page is `workbench/routes/web.php` and `workbench/resources/views/mariner-preview.blade.php`; `testbench.yaml` names `sail dev`'s URLs.

To try [Mariner in front](#mariner-in-front-in-development) instead, start `sail dev` with `--proxy` and open its port:

```bash
cd integrations/laravel && composer preview                                                    # Laravel on 8090
node packages/mariner/bin/index.mjs dev --all --proxy http://localhost:8090 --rootBase mariner --port 3200   # from the root
```

`http://localhost:3200/` is the same page with `sail dev` in front: Laravel answers each mode's page whole, with the cargo scripts and `Mariner-Stream`, and `sail dev` renders, streams and serves the scripts, which the page then loads from `/mariner/` on its own origin (`MARINER_PREVIEW_ROOT` for another root base). The page's texts say which way it runs.

## Testing your app

The middleware calls the service through Laravel's HTTP client, so `Http::fake()` answers for it in your tests:

```php
Http::fake([config('mariner.url') => Http::response([
    'islands' => [['app' => 'catalog', 'html' => '<ul>…</ul>', 'attributes' => ['src' => '/cdn/catalog/navigator-x.js', 'ssr' => '']]],
    'head' => '', 'context' => 'c', 'cacheControl' => 'no-cache', 'cookies' => [],
])]);
```

Or leave `MARINER_RENDER_URL` unset in the testing environment: nothing is asked, and the islands come out without `ssr`.

In streamed mode the calls ask for NDJSON. Fake the start line, one line per app, then the end line, with `Content-Type: application/x-ndjson`, and read the page with `streamedContent()`. In any order a page writes each app line's `markup`; in order, each island from the line's `islands` (matched by `id`: `html`, `attributes`) and its `head`:

```php
Http::fake([config('mariner.url') => Http::response(
    json_encode(['type' => 'start', 'head' => '']) . "\n"
    . json_encode(['type' => 'app', 'app' => 'catalog', 'islands' => [], 'head' => '', 'markup' => '<template data-mariner-result="catalog">…</template><mariner-swap hidden></mariner-swap>']) . "\n"
    . json_encode(['type' => 'end', 'context' => 'c', 'cacheControl' => 'no-store', 'cookies' => []]) . "\n",
    200,
    ['Content-Type' => 'application/x-ndjson'],
)]);
$this->get('/shop')->streamedContent();
```

With the [pipe form](#the-pipe-form) the call goes to the page endpoint, the render URL's sibling. Fake it with the page Mariner would answer, as HTML; a streamed answer comes whole from the fake, and `streamedContent()` reads it:

```php
Http::fake([str_replace('/render', '/page', config('mariner.url')) => Http::response(
    '<!doctype html><html><head></head><body><mariner-island name="catalog" ssr src="/cdn/catalog/navigator-x.js"><ul>…</ul></mariner-island></body></html>',
    200,
    ['Content-Type' => 'text/html; charset=utf-8', 'Cache-Control' => 'no-cache'],
)]);
```

## Limits

- Islands do not nest: an island's content is its fallback or its HTML.
- The parser reads HTML as a browser's tokenizer does, without building a tree: an island inside a `<template>` is rendered too, and a props script child should come before elements with implied end tags (`<li>`, `<p>`).
- Buffered, the page waits for its slowest call; [streamed mode](#streamed-mode) doesn't, but its page is never cached.
- A redirect while an app renders does not redirect the page unless you ask for it ([An island's redirect](#an-island-s-redirect)), and never a streamed one: the island is left to the browser.
- The package is not on Packagist yet ([Install](#install)).
