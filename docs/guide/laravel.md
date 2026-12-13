# Laravel

The `mariner-fe/laravel` package puts the apps you built with Mariner on the pages of your Laravel app, with their HTML already in the page.

`@mariner` in a Blade view writes a tag where an app goes. A middleware asks a Mariner server for the apps' HTML and puts it into the tags before the page goes out.

<Diagram label="Your Blade view writes the tags with @mariner. The middleware holds the finished page, asks a Mariner server to render the apps, and puts their HTML into the tags.">
  <Flow>
    <Box title="Your view" note="@mariner writes the tag" />
    <Arrow label="the page" />
    <Box title="The middleware" note="fills in the tags" />
    <Arrow both label="apps’ HTML" />
    <Box kind="mariner" title="A Mariner server" note="renders the apps" />
  </Flow>
</Diagram>

The middleware, on a route:

```php
// routes/web.php
Route::get('/shop/{category}', fn (string $category) => view('shop', ['category' => $category]))
    ->middleware('mariner');
```

The tag, in the view:

```blade
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  @mariner('catalog', ['category' => $category])
</body>
```

And where Mariner is, in your `.env`:

```ini
MARINER_RENDER_URL=http://mariner.internal:3000/cdn/_mariner/render
MARINER_RENDER_SECRET=…   # the server's SAIL_RENDER_SECRET
```

When Mariner is slow or down, the page goes out anyway, and the apps start in the browser.

::: tip Laravel and the other backends
The other languages' packages send the whole page to Mariner. Laravel's asks for each app's HTML and places it itself, unless you choose [the pipe form](#the-pipe-form). What is the same for every backend is on [From Your Backend](./backends).
:::

::: warning Experimental
The Laravel package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Laravel 13 (PHP 8.6, Orchestra Testbench 11) and declares Laravel 12 and 13, PHP 8.3 and later.
:::

## What You Need

- PHP 8.3 or later, Laravel 12 or 13.
- Apps built for the server, a Mariner server and the island runtime ([What You Need](./backends#what-you-need)).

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

## The Middleware

The package registers the middleware as `mariner`. Put it on the routes whose pages have apps to render:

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

It works on a `200` HTML response that is neither streamed nor a file, for any request but `HEAD`. Everything else goes out as your app made it. For a response you stream yourself, there is [`Mariner::island()`](#streamed-responses-the-inline-helper).

[How the Middleware Fills the Page](#how-the-middleware-fills-the-page) has every step.

## The Blade Directive

`@mariner(app, props, options)` writes an **island**, the tag an app goes into:

```blade
@mariner('catalog', $props, ['id' => 'catalog-1', 'loading' => 'visible'])
```

```html
<mariner-island name="catalog" ssr id="catalog-1" loading="visible" props='{"category":"boots"}'></mariner-island>
```

- **Props** are an array with keys, an object, or anything that encodes as a JSON object (a model, a collection with keys).
- **Options** are the tag's attributes: `id`, `loading` (`eager`, `visible`, `idle`), `timeout`, `class`, or any other.

### An App Only the Browser Starts

Some apps are not built for the server, or should not render there on this page. Say `'client'`:

```blade
@mariner('promo', $props, 'client')
@mariner('promo', $props, ['client', 'id' => 'promo-1'])
```

The island is left out of every call to Mariner, and its app starts in the browser.

### A Fallback

The directive's island is empty: until the app's HTML is in it, there is nothing to show. To give it a fallback, write the tag by hand. The middleware renders hand-written islands too:

```html
<mariner-island name="catalog" ssr>…</mariner-island>
```

[The Directive in Detail](#the-directive-in-detail) has the escaping and the other forms.

## Cargo From the Backend

Your controller often has an app's data already: the signed-in user, their cart, the model the page is about. Give it to the app with `Mariner::cargo()`. It becomes the app's [cargo](./cargo), the data its `useCargo()` returns, so the app needs no `cargo.ts` that fetches it again:

```php
use Mariner\Laravel\Facades\Mariner;

public function show(Product $product)
{
    Mariner::cargo('account', ['name' => auth()->user()->name, 'plan' => 'pro']);
    Mariner::cargo(['catalog' => $product->only('id', 'name', 'price'), 'reviews' => $product->reviews]);

    return view('shop.product', compact('product'));
}
```

It takes an app's name and its data, or the data of several apps by name. Call it in the controller, before the islands render.

The app must be built to take it: with cargo mode `page`, `runtime` or `inline`. An app in mode `build` refuses it and starts in the browser with the data it was built with ([which mode does what](./ssr-cargo)).

::: warning The data is in the page, in the clear
Anyone who loads the page reads it, and so does every script on the page. Give an app only what its browser code may see: never a token, a secret or another visitor's data.
:::

[How Cargo Reaches the App](#how-cargo-reaches-the-app) has the rest.

## Streamed Mode

By default the page waits for its slowest app. In streamed mode it goes out before its apps have rendered, and each app's HTML follows as its render finishes. There are two orders:

<StreamOrders />

Turn it on for a route:

```php
Route::get('/shop', ShopController::class)->middleware('mariner:stream');
Route::get('/guides/{slug}', GuideController::class)->middleware('mariner:in-order');
```

- **In any order** (`stream`): the whole page at once, each island showing its fallback, then each app's HTML as it arrives. A slow app holds only its own islands. For dashboards and pages of independent widgets, or a slow app below the fold.
- **In order** (`in-order`): the page top to bottom, each island written in its place once its app's HTML came. It is visible without JavaScript (crawlers), and no fallback shows for an island that rendered. A slow app holds everything after its island. For content pages whose islands near the top are fast, and for SEO.

Load the island runtime with `async`, in either order. A module without it runs only after the whole document is parsed, which on a streamed page is when the last result arrives:

```blade
<script type="module" async src="https://cdn.example.com/cdn/mariner-island.js"></script>
```

For every route, set `MARINER_STREAM=true` (in any order) or `MARINER_STREAM=in-order`. A route's parameter wins: `buffered` turns streaming off, `stream` and `in-order` pick the order.

Two things to know first:

- **A streamed page is never cached** (`no-store, private`), and it sets the [canary](./releases) cookie (`mariner_seed`) for every visitor who has none.
- **Nothing on the way to the browser may collect the page first**, PHP's output compression included: [What Streaming Needs on the Way](#what-streaming-needs-on-the-way).

[How a Streamed Page Is Sent](#how-a-streamed-page-is-sent) has the steps and what happens when something fails. [Streamed Pages](./ssr-streaming) has the trade-offs.

## Apps With Routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history) renders the route of the page's URL on the server ([Helm on the server](./ssr-state-and-routes#helm-on-the-server)). When your apps' routes start below a path, say which:

- `MARINER_BASE` (`mariner.base`) for every page
- a middleware parameter for a group of routes, in place of it: `->middleware('mariner:/docs')`. It combines with the streaming ones: `mariner:/shop,in-order`
- a `base` option for one inline call: `Mariner::island('catalog', $props, ['base' => '/shop'])` (`''`: none). It is not written on the tag

It is the same base the page gives the browser in `window.__MARINER__.helm.base`. When the page sets none, Helm takes the one the server rendered with. A base that is not a path starting with `/` fails the call: the page's apps start in the browser, with one warning.

An app may also redirect while it renders: [An Island's Redirect](#an-island-s-redirect).

## When Something Fails

The page goes out either way.

**The call fails.** That is a timeout, a connection failure, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), a body that is not JSON, or an answer that does not match the islands sent. The page goes out with its content as it was, and one warning is logged. The only change is that its islands lose `ssr`: a browser would otherwise take an island's fallback for the app's HTML. Without `ssr`, each app starts in the browser, over the fallback. The page sets no cookie and keeps its own `Cache-Control`.

**One app fails:** it throws on the server, was built without `ssr`, or takes longer than `--render-timeout`. Its island keeps its fallback and the app starts in the browser, from the release Mariner chose. The others are rendered. One warning lists them.

**Keep Mariner's timeout below Laravel's.** `sail serve --render-timeout` is in milliseconds (3000 by default), `MARINER_RENDER_TIMEOUT` in seconds (1.5 by default). With `--render-timeout 1000`, a slow app fails its own island inside the service, and the service still answers with the others. If Laravel's timeout comes first, the whole call fails and every app of the page starts in the browser.

This is the buffered page's in the default form. [A streamed page](#when-something-fails-on-a-streamed-page) and [the pipe form](#its-timeout-and-failures) have their own.

## In Development

`sail dev` answers the same endpoint. Point the package at it, and your Laravel pages render the apps from their sources. An edit shows on the next page load.

```ini
# your local .env
MARINER_RENDER_URL=http://localhost:3000/cdn/_mariner/render
MARINER_RENDER_TIMEOUT=6       # sail dev takes up to 5 seconds, an app's first render the longest
```

In the layout, load `sail dev`'s `importmap.js` before the island runtime ([the dev import map](./dev-server#the-dev-import-map)). It sets up React Fast Refresh, and it removes an app's dev CSS links once the app has mounted, so that CSS hot updates work:

```blade
@env('local')
  <script src="http://localhost:3000/cdn/importmap.js"></script>
  <script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
@else
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
@endenv
```

`sail dev` has no releases, so each island's `src` is the app's dev `navigator.js`. Its answer is always `no-store` (the middleware marks the page so). It ignores the secret, so the rest of your settings stay as they are ([The endpoint in `sail dev`](./render-service#the-endpoint-in-sail-dev)).

You can also [put `sail dev` in front of Laravel](#mariner-in-front-in-development).

## Testing Your App

Leave `MARINER_RENDER_URL` unset in the testing environment: nothing is asked, and the islands come out without `ssr`.

Or answer for Mariner yourself. The middleware calls the service through Laravel's HTTP client, so `Http::fake()` works:

```php
Http::fake([config('mariner.url') => Http::response([
    'islands' => [['app' => 'catalog', 'html' => '<ul>…</ul>', 'attributes' => ['src' => '/cdn/catalog/navigator-x.js', 'ssr' => '']]],
    'head' => '', 'context' => 'c', 'cacheControl' => 'no-cache', 'cookies' => [],
])]);
```

A Laravel response keeps its `original` view, so `assertViewIs` and `assertViewHas` still work. For the other forms, see [Faking Streamed and Piped Pages](#faking-streamed-and-piped-pages).

## Configuration

The URL and the secret are enough to start. All the settings:

| Key                 | From                        | Default                                                      | What it is                                                                                                               |
| ------------------- | --------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `url`               | `MARINER_RENDER_URL`        | none                                                         | The endpoint's whole URL. With none, nothing is asked and the apps start in the browser                                  |
| `secret`            | `MARINER_RENDER_SECRET`     | none                                                         | Sent as `Authorization: Bearer …`                                                                                        |
| `timeout`           | `MARINER_RENDER_TIMEOUT`    | `1.5`                                                        | Seconds one call may take, connecting included                                                                           |
| `base`              | `MARINER_BASE`              | none                                                         | The page base for [apps with routes](#apps-with-routes)                                                                  |
| `calls`             | `MARINER_CALLS`             | `page`                                                       | `page`: one call per page view. `app`: [one per microfrontend](#one-call-per-microfrontend)                              |
| `stream`            | `MARINER_STREAM`            | `false`                                                      | [Streamed mode](#streamed-mode) on every route with the middleware: `true` in any order, or `in-order`                   |
| `stream_head_wait`  | `MARINER_STREAM_HEAD_WAIT`  | `1`                                                          | Seconds a streamed page waits for the [early head](#the-early-head) before going on                                      |
| `proxy`             | `MARINER_PROXY`             | `false`                                                      | [Proxy mode](#proxy-mode) on every request, not only those Mariner sends                                                 |
| `island_redirects`  | `MARINER_ISLAND_REDIRECTS`  | `false`                                                      | `true`: an island that redirected while rendering makes the page a `302` ([An Island's Redirect](#an-island-s-redirect)) |
| `form`              | `MARINER_PAGE_FORM`         | `render`                                                     | `render`: the package places the HTML. `pipe`: [the page goes to Mariner whole](#the-pipe-form)                          |
| `reuse_connections` | `MARINER_REUSE_CONNECTIONS` | `true`                                                       | PHP 8.5+: the calls reuse the PHP process's [connections to the service](#connections-to-the-service)                    |
| `socket`            | `MARINER_RENDER_SOCKET`     | none                                                         | A [Unix domain socket](#over-a-unix-socket) every call connects to, in place of the URL's host and port                  |
| `forward_headers`   |                             | `cookie`, `mariner-release`, `accept-language`, `user-agent` | The page request's headers [sent along](#what-is-forwarded)                                                              |
| `forward_cookies`   |                             | `null`                                                       | The cookies of the forwarded `Cookie` header: `null` all of them, or a list of names                                     |

To change the lists, publish the file: `php artisan vendor:publish --tag=mariner-config` writes `config/mariner.php`.

In production, install with Composer's [optimized class map](#the-autoloader). Behind a load balancer, configure Laravel's trusted proxies ([What Is Forwarded](#what-is-forwarded)).

## Limits

- Islands do not nest: an island's content is its fallback or its HTML.
- The parser reads HTML as a browser's tokenizer does, without building a tree. So an island inside a `<template>` is rendered too, and a props script child should come before elements with implied end tags (`<li>`, `<p>`).
- Buffered, the page waits for its slowest call. [Streamed mode](#streamed-mode) doesn't, but its page is never cached.
- The package is not on Packagist yet ([Install](#install)).

## Advanced

### How the Middleware Fills the Page

For each page it works on, the middleware:

1. **Finds the islands**, the page's `<mariner-island … ssr …>…</mariner-island>` tags. The attributes may come in any order, quoted either way or not at all, and character references in them are decoded. It skips comments, scripts, styles, textareas and attribute values. Islands without `ssr` are left alone, and so are islands the [inline helper](#streamed-responses-the-inline-helper) already rendered.
2. **Reads each island's props** as the browser does: the `props` attribute, else the `<script type="application/json">` that `props-from` names, else the island's first direct `<script type="application/json">` child (a `data-mariner="cargo"` script is not props). An island whose props are not a JSON object is not sent: it loses `ssr` and its app starts in the browser, with one warning in the log.
3. **Sends them all in one `POST`** (or [one per app](#one-call-per-microfrontend)).
4. **Puts the answer in.**

What the call has:

- `islands: [{ app, props, id }]`, with `id` when the island has one, so `useId` matches in the browser
- `request: { url, headers }`
- `nonce` ([CSP Nonce](#csp-nonce))
- for a visitor without a `mariner_seed` cookie, a `seed` drawn once per page view
- when the page view rendered islands inline before, their `context`, so every island of the page renders with the same releases and cargo

Where the answer goes:

- **Each island's `html`** replaces its content. A props script child is kept before it.
- **Each island's `attributes`** are set: `src` (the pinned release) is added or replaced, and `ssr` stays only when the island got HTML. An island the service could not render keeps its fallback, loses `ssr`, and its app starts in the browser with the pinned `src`. Its `error` goes to the log.
- **`head`** goes before `</head>`. A page without one gets it after `<body …>`, or else before the first island.
- **Each of `cookies`** becomes a `Set-Cookie`. The canary seed (`mariner_seed`) keeps a visitor on one side of a canary. It is a functional cookie, set only when a canary used it. The override cookie is `mariner_release`. Laravel encrypts neither: the provider adds them to `EncryptCookies::except()`.
- **`cacheControl: "no-store"`** makes the page `Cache-Control: no-store, private` ([Caching](#caching)).

The response's `Content-Length` is dropped, since the body changed.

### The Directive in Detail

- **Props:** `[]` becomes `{}`, `null` writes no `props`, and a list throws an `InvalidArgumentException`.
- **Options:** `true` writes the name alone, `false` and `null` write nothing.
- **`'ssr' => false`** says the same as `'client'`, and `'ssr'` is the default, written out. Any other mode throws an `InvalidArgumentException`.
- **Escaping** follows the [Islands guide](./islands#from-a-server-template) for an attribute. The props' JSON goes in single quotes, with `&`, `<`, `>` and `'` written as character references. The browser decodes them, so the island reads the same JSON: quotes, `</script>`, `&` and any Unicode text come through unchanged. The other attribute values are HTML-escaped. JSON keeps Unicode as it is (`é`, not `\u00e9`), except U+2028 and U+2029.
- **`Mariner::tag($app, $props, $options)`** returns the same tag as an `HtmlString`.

### One Call per Microfrontend

With `MARINER_CALLS=app`, the middleware groups the page's islands by app and sends one call per app, in parallel (`Http::pool()`). A load balancer can then spread them over instances of the service.

The page is the one a single call gives: each island in place, the head parts in the order of the apps' first islands, `no-store` when any call says so, each cookie once. Every call sends the page view's seed, so a canary splits every app with it. The seed's cookie is set when a call returns it.

A call that fails leaves only its app's islands to the browser, with one warning naming the app. A later inline call sends every call's `context`. The page waits for the slowest call: within `MARINER_RENDER_TIMEOUT`, as one call does. [Streamed mode](#streamed-mode) does not wait.

### Streamed Responses: the Inline Helper

The middleware cannot change a response you stream yourself: it is written after the middleware has returned. For those, `Mariner::island()` renders one island where you call it, with one call to the service per island:

```php
use Mariner\Laravel\Facades\Mariner;

return response()->stream(function () use ($product) {
    echo view('shop.top');
    echo Mariner::island('catalog', ['category' => $product->category], ['id' => 'catalog-1']);
    echo Mariner::island('reviews', ['product' => $product->id], ['id' => 'reviews-1']);
    echo view('shop.bottom');
});
```

Each call returns the island's tag with the app's HTML in it. Before it comes the head part this call gave: the app's CSS link and its cargo, the first time the page view has the app. The CSS link and the JSON script work in the body too. The island carries `data-mariner-rendered`, so the middleware leaves it alone.

The calls of one request share a page view. Each sends the `context` the previous call returned, so every island renders the same releases with the same cargo, and each app's head part comes once.

A failed call returns the island without `ssr` (its app starts in the browser) and logs one warning. Without a configured URL, or with `'client'` (`'ssr' => false`), nothing is asked.

#### Its Cookies and Caching

A stream's headers go out before its body is written. So the cookies and `no-store` from calls made while streaming cannot reach the response. With the `mariner` middleware on the route, calls made _before_ the response is returned are applied to it, streamed or not:

```php
Route::get('/shop/{product}', function (Product $product) {
    $catalog = Mariner::island('catalog', ['category' => $product->category]); // before the stream

    return response()->stream(function () use ($catalog) {
        echo view('shop.top'), $catalog, view('shop.bottom');
    });
})->middleware('mariner');
```

Otherwise, set `Cache-Control: no-store` yourself on streamed pages with islands.

The seed cookie needs nothing. For a visitor without one, the middleware draws the page view's seed when the route returns a streamed HTML page and sets its cookie on the response, and the calls made while streaming send that seed. So a new visitor stays on their side of a canary on the next page.

### How Cargo Reaches the App

`Mariner::cargo()` keeps the values for the request. A later call replaces an app's value for the calls not made yet, and `null` is a value. A list throws an `InvalidArgumentException`, and so does data that cannot be JSON. For a streamed response, call it before `Mariner::island()`.

**To the server's render.** Every render call sends `cargo` with the values of the apps it has islands of: the one call of a page, each call per microfrontend, the streamed calls in both orders and `island()`'s. The service renders each app with its value in place of a run of its cargo, by the app's cargo mode ([Cargo From the Backend](./ssr-cargo)):

- An app in mode `page`, `runtime` or `inline` takes it. The answer is `no-store`, so the page is `no-store, private`.
- An app in mode `build`, or with no cargo, refuses it, and its islands mount in the browser with the data the app was built with (one warning).
- An app in mode `page` given nothing gets `null`.

**To the browser, one script per app.** The app's browser code reads its value from a `<script type="application/json" data-mariner="cargo" data-app="…">` in the page. Every app given cargo gets exactly one. The answer's head part brings it when the app rendered. Otherwise the middleware writes it: for the apps the page has no `ssr` island of (a client-only island, an island with `'client'`), when no render service is configured, and when the call failed.

- A buffered page has it before `</head>` (else after `<body>`, else before the first island).
- A streamed page has it before `</head>` for an app without `ssr` islands. For an app with some, it comes by the end of the body when no line of its call brought it.
- `Mariner::island()` writes it before the island it returns, when the page view has no script for the app yet.

The scripts carry the page's CSP nonce ([CSP Nonce](#csp-nonce)) and are escaped as the service writes them (`embeddedCargo`): the JSON's `<`, U+2028 and U+2029 as JSON escapes, so the text never ends the script, and the app's name HTML-escaped. A script the middleware writes changes no `Cache-Control`: the page is yours, as any page your controller fills with the visitor's data.

### How a Streamed Page Is Sent

For a `200` HTML page with `ssr` islands, the middleware returns a `StreamedResponse` with the page's headers and:

1. **Headers, before any app renders:** `Cache-Control: no-store, private` and `X-Accel-Buffering: no`. For a visitor without one, it also sets the `mariner_seed` cookie with the seed every call sends. The page's cookies and cache control can't wait for the answers, which come after the headers, so the seed cookie goes to every new visitor, canary or not. It is a functional cookie.
2. **The calls, all at once:** one, whose answer streams ([NDJSON](./ssr-streaming#the-streamed-call-ndjson)), or with `MARINER_CALLS=app` one per app. They run together on one curl multi handle, each answer read as it arrives. Every island needs an `id`: one without gets `mariner-1`, `mariner-2` and so on, skipping the page's own ids. Two islands with the same `id` can't both stream: the second is left to the browser, with a warning.
3. **The page up to `</head>`**, flushed, then the [early head](#the-early-head) there: each app's stylesheet and module.
4. **The islands**, as below.
5. **The rest of the page:** `</body></html>`.

**The islands in any order.** The page goes out up to its last `</body>`, each `ssr` island as a `stream` island that shows its fallback. Then comes each app's result as it arrives: its `markup`, written and flushed. The island runtime moves the app's cargo and state into `<head>`, puts the HTML in and hydrates it ([Streamed Results](./islands#streamed-results-stream)).

**The islands in order.** The page goes out in segments. At each island, in page order, the middleware waits for its app's result, then writes and flushes the island in its place:

- the app's head part (cargo, state) before its first island
- the island with the result's attributes (`src`, `ssr`) and its server HTML (a props script child kept before it)
- a bare `<mariner-swap hidden>` after it, which begins it at once and then leaves the page. `hidden` keeps it out of the page's layout, a grid of islands included

A result that came before its turn waits for it. No `stream` attribute. The calls say `inOrder`, so a React island's HTML comes in parts: its shell first (it hydrates), then each Suspense part written after its marker as it resolves, and what follows the island once its last part came ([React's HTML in parts](./ssr-streaming#react-s-html-in-parts)).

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

`Mariner::island()` in the view still renders while the view is built, before the first byte. Use `@mariner` for the islands that should stream.

#### The Early Head

Each call's first line, sent before any app renders, names each of its apps' stylesheet and module: `<link rel="stylesheet" data-mariner-css>` (the chosen release's CSS file) and `<link rel="modulepreload">` of exactly the island's pinned `src`. The middleware flushes the top of the page, waits for that line (with `MARINER_CALLS=app`, for every call's, written in the apps' first-island order), and writes it before `</head>`.

So the browser fetches each app's CSS and code while the service renders. A stylesheet in `<head>` holds the page's rendering until it loads: no HTML shows unstyled. The app results then carry no stylesheet.

The service needs only the releases to give it, so it comes in milliseconds. The wait is bounded by `MARINER_STREAM_HEAD_WAIT` (1 second by default): past it the page goes on, and the early head is written where the page is when it comes, still before the results that need it. `sail dev`'s endpoint gives it once the apps' navigators are imported, which can take seconds for the first page after a start.

#### When Something Fails on a Streamed Page

- **A call fails, times out or stops before its end line:** in any order, its apps that sent nothing stay `stream` islands, and the island runtime mounts them over their fallbacks when the document ends, right after. In order, each of their islands is written with its fallback and without `ssr`, and mounts at its marker. One warning names the apps. The results that arrived stay.
- **An app's render fails or times out in the service:** its island keeps its fallback and mounts with the pinned `src` (in order: written with its fallback, without `ssr`). Its `error` goes to the log.
- **The service can't be reached:** the page is its fallbacks, and the apps start in the browser.
- **PHP compresses its output** (`zlib.output_compression`, `ob_gzhandler`): the page renders buffered instead, with a warning.
- **The service sets a cookie other than the seed:** it's logged, since the headers are gone.

#### What Streaming Needs on the Way

- **`zlib.output_compression` off**, as above.
- **`output_buffering`** may stay on. The middleware flushes PHP's buffer after each part, as `response()->eventStream()` does. A buffer the app opens itself holds the page back until it closes. Under PHPUnit it doesn't flush, so `streamedContent()` reads the whole page.
- **nginx:** `fastcgi_buffering` and `proxy_buffering` give way to the response's `X-Accel-Buffering: no`, unless `fastcgi_ignore_headers` or `proxy_ignore_headers` lists it. Its `gzip` may stay on: it compresses a streamed page part by part, each part flushed as it comes.
- **Octane with FrankenPHP:** streams as it is. Octane's Caddyfile compresses responses (`encode zstd br gzip`), but a streamed page goes out uncompressed: its first part is flushed before Caddy's 512-byte minimum, so Caddy leaves it as it is. Pages Laravel sends whole are still compressed.
- **Other proxies, CDNs and compression in front of PHP** must pass chunks through. Check with `curl --no-buffer`: the page should print before the islands' results.

#### Where Streaming Is Tested

- **PHP's built-in server**, in the package's tests (`php -S`) with `output_buffering=4096`, where each flushed part reaches the client on its own. Against a stand-in endpoint whose apps finish at 200, 400 and 600 ms: in any order, the top of the page at 0 ms, the early head and the rest of the page at 4 to 17 ms, the results at 211, 411 and 614 ms with one call (206, 406 and 605 ms with one call per app). In order, with the islands fast (200 ms), slow (600 ms) and mid (400 ms) in that order: the page up to the first island at 5 ms, fast at 205 ms, slow and mid together at 606 ms. An early head 300 ms late with a 100 ms wait: the page went on at 105 ms, the stylesheets at 305 ms.
- **As production serves pages:** nginx (gzip on) in front of PHP-FPM, and Laravel Octane with FrankenPHP through Octane's own command and Caddyfile. Both orders, with and without `Accept-Encoding: gzip`, against the same stand-in endpoint. In any order, the page came at 5 to 20 ms and the results at about 210, 410 and 610 ms. In order, fast came at about 210 ms, then slow and mid together at about 610 ms. Under Octane's long-lived workers, each new visitor got a seed of its own and a returning one got none. Mariner's repository runs these checks in CI (`laravel-stack.integration.test.ts`, over its bench's PHP stack).
- **Not tested:** Octane with Swoole or RoadRunner, Apache, and the proxies and CDNs in front of your server. Check them with `curl --no-buffer` before relying on them.

### The Pipe Form

The middleware speaks to Mariner in two forms, chosen with `MARINER_PAGE_FORM` (`mariner.form`):

- **`render`** (the default): what this page describes so far. The middleware sends the islands to the render endpoint as JSON and places the answers in the page itself: one call or one per app, buffered or streamed.
- **`pipe`**: the middleware posts the finished page as it is to the [page endpoint](./render-service#a-whole-page-the-page-endpoint) (`POST /{rootBase}/_mariner/page`, the sibling of `MARINER_RENDER_URL`). It sends Mariner's answer, the page with its islands rendered, to the browser as it arrives. This is the form the other backends' packages use ([the pipe](/api/server/endpoints#the-pipe)).

```ini
MARINER_RENDER_URL=http://mariner.internal:3000/cdn/_mariner/render   # the pipe posts to …/cdn/_mariner/page
MARINER_PAGE_FORM=pipe
```

#### Choosing a Form

- **`pipe`** when PHP is what runs out first (PHP-FPM's children, a server's CPU) and Mariner has room. It suits buffered pages above all (every measure below is better or the same), and pages with large islands, where PHP saves the most (−8 to −18%).
- **`render`** for streamed pages whose first byte matters, with `MARINER_CALLS=app` (the pipe is one call; Mariner plans its own renders), when the early head belongs in `<head>`, or when Mariner's CPU is what runs out first.

`render` is the default because a streamed page, whose point is its first byte, gets it later through the pipe, and on a light page the stack as a whole spends more.

The pipe against the render calls, the mean change over the pairs with its 95% interval:

| Measure                  | Buffered, light   | In order, light  | Any order, light  | Buffered, heavy   | In order, heavy   | Any order, heavy  |
| ------------------------ | ----------------- | ---------------- | ----------------- | ----------------- | ----------------- | ----------------- |
| PHP's CPU per view       | −4.7% (−6.0…−3.4) | −6.7% (−11…−2.5) | −5.2% (−7.6…−2.8) | −7.7% (−12…−3.7)  | −17% (−31…−1.8)   | −18% (−24…−12)    |
| First byte, p50          | −2.1% (−3.5…−0.7) | +28% (+26…+30)   | +28% (+28…+28)    | −0.8% (−1.1…−0.5) | +37% (+5.9…+69)   | +31% (+21…+42)    |
| The whole view, p50      | −2.0% (−3.3…−0.8) | no clear change  | −4.4% (−5.9…−2.8) | −0.8% (−1.1…−0.5) | no clear change   | −3.0% (−4.9…−1.2) |
| PHP's peak memory        | no clear change   | no clear change  | no clear change   | no clear change   | −5.1% (−5.3…−4.9) | no clear change   |
| Mariner's CPU per view   | +60% (+46…+74)    | +85% (+44…+126)  | +78% (+68…+88)    | no clear change   | no clear change   | no clear change   |
| All three's CPU per view | +4.2% (+3.1…+5.4) | no clear change  | +7.0% (+4.8…+9.1) | −0.8% (−1.2…−0.3) | no clear change   | −2.2% (−4.3…−0.2) |

In absolute terms:

- PHP spends 0.1 to 0.2 ms less per light view and 0.3 to 0.9 ms less per heavy one. It builds and reads no JSON and places nothing.
- A streamed page's first byte comes 0.6 ms (light) to 1 ms (heavy) later.
- On the light page Mariner spends 0.26 to 0.44 ms more per view, since it now reads, scans and sends the whole page.

The p95s moved the same way where the interval was clear. Measured on Mariner's bench (`pnpm bench:pairs laravel.front-{mode}.{page}.w1 laravel.pipe-{mode}.{page}.w1`): nginx and PHP-FPM, a static pool of 8 with OPcache, one `sail serve --render` worker, on an Apple M5 in December 2026. The light page has three small islands and ran at 200 views a second, the heavy page two large ones at 15.

#### What It Sends

The page goes as [proxy mode](#proxy-mode) makes it: its `ssr` islands as Blade wrote them, and a cargo script before `</head>` for each app given [`Mariner::cargo()`](#cargo-from-the-backend), which Mariner reads as the page view's cargo. The rest goes in the call's headers:

| Header                                                            | What it is                                                                                                                                                                                        |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Authorization`                                                   | `Bearer` and `MARINER_RENDER_SECRET`, as every call                                                                                                                                               |
| `Mariner-Url`                                                     | The page's full URL (`$request->fullUrl()`)                                                                                                                                                       |
| the forwarded headers                                             | `forward_headers` and `forward_cookies`, as for the render calls ([What Is Forwarded](#what-is-forwarded)); no `User-Agent` but the visitor's                                                     |
| `Mariner-Page-Cache-Control`, `-Content-Security-Policy`, `-Vary` | The page's `Cache-Control`, `Content-Security-Policy` and `Vary`, when it has them. Without a policy header, Laravel's Vite nonce goes as `script-src 'nonce-…'`, so what Mariner adds carries it |
| `Mariner-Base`                                                    | The route's base, else `MARINER_BASE`, checked as for the render calls                                                                                                                            |
| `Mariner-Stream`                                                  | `buffered`, `in-order` or `any-order`: the route's parameter (`mariner:stream`, `mariner:in-order`, `mariner:buffered`), else `MARINER_STREAM`                                                    |

#### What Comes Back

**Buffered**, the middleware reads the answer whole and makes it the response's content. The page's headers and cookies stay, `Cache-Control` is the answer's (the strictest of the page's and the render's), `Vary` gets the names it lacks, and each of the answer's cookies is added.

**Streamed** (`in-order` or `any-order`), it returns a `StreamedResponse` with the page's headers, `Cache-Control: no-store, private`, `X-Accel-Buffering: no` and the seed cookie Mariner sets for a visitor without one. It writes and flushes each part of the answer as it arrives, on one curl multi handle it ticks itself. Mariner places the islands: [in order](#how-a-streamed-page-is-sent), each island in its place once its app rendered, and in any order the page at once and each app's result before `</body>`.

Islands Mariner could not render keep their fallbacks, and their apps start in the browser. Buffered, the answer's `Mariner-Island-Errors` header names them and the middleware logs one warning. Streamed, they are in Mariner's log. A buffered answer also names where an island redirected (`Mariner-Island-Redirect`), for the page's own [redirect](#an-island-s-redirect). PHP compressing its output makes a streamed route buffered, as in the render form.

#### Its Timeout and Failures

`MARINER_RENDER_TIMEOUT` is the deadline for the answer's first byte: connecting, sending the page and Mariner's render (buffered) or its first part (streamed, which leaves before any island renders). After it nothing bounds the answer but Mariner's own `--render-timeout`, which bounds each render.

- **Until the first byte**, any failure (no connection, the timeout, a status other than `200`, an answer that is not a page, an empty one) sends the page as it was posted, its islands without `ssr` and its cargo scripts in, with one warning. The apps start in the browser. So does a buffered answer that breaks off, since nothing has gone out yet.
- **After it**, a streamed answer that breaks off can't be taken back: the page ends there, with one warning.

#### What Differs From the Render Form

- Streamed, the [early head](#the-early-head) (each app's stylesheet and module) is written before the app's first island, not in `<head>`: Mariner places it as its proxy does. `MARINER_STREAM_HEAD_WAIT` and `MARINER_CALLS` are the render form's. Mariner plans the pipe's renders itself.
- The page goes out once Laravel has made it whole and Mariner has answered its first part. So a streamed page's first byte comes a little later than the render form's, which flushes the top of the page before it calls.
- Against `sail dev`, a streamed page gets no seed cookie: `sail dev` has no releases to choose, and in the pipe the seed is Mariner's (the render form's streamed pages draw their own).

#### When the Page Keeps the Render Form

With `MARINER_PAGE_FORM=pipe`, these pages still go through the render calls:

- a page whose view rendered an island with [`Mariner::island()`](#streamed-responses-the-inline-helper) before the middleware ran: those calls' `context` (releases, cargo) has no place in the pipe
- a page whose `Content-Type` names a charset other than UTF-8: the page endpoint takes UTF-8 only

A page without an `ssr` island makes no call in either form. [Proxy mode](#proxy-mode) makes no call either: Mariner in front renders the page.

### An Island's Redirect

When an app goes elsewhere while it renders, its island is left to the browser, where the app goes there itself ([An Island's Redirect](./backends#an-island-s-redirect)). It is no failure: the log gets one info line with the app and the URL. `RenderedIsland::$redirect` holds the URL for code that calls `RenderClient` itself.

With `MARINER_ISLAND_REDIRECTS=true` the page itself becomes the redirect, in both [forms](#the-pipe-form). Not a [streamed page](#streamed-mode), and not one that writes islands with [`Mariner::island()`](#streamed-responses-the-inline-helper): their status has left before the islands render.

### What Is Forwarded

Each call sends the page's full URL (`$request->fullUrl()`) and the headers in `forward_headers` ([which, and why](./backends#what-is-forwarded)). Laravel's session cookie goes with the `Cookie` header. To send only Mariner's cookies, set `'forward_cookies' => ['mariner_seed', 'mariner_release']`.

Behind a load balancer, configure Laravel's trusted proxies, so the URL is `https`. The `Secure` flag of the canary cookie follows it.

### CSP Nonce

When the page has a Content Security Policy nonce through Laravel's Vite (`Vite::useCspNonce()`, usually in a middleware), the call sends it as `nonce`. The head part's `<link>` and `<script>` tags then carry it. Mariner's own scripts read the nonce from the page as described in [Content Security Policy](./csp), for example from `<meta property="csp-nonce" nonce="…">`.

### Caching

The middleware never makes a page more cacheable than it was. The service answers `cacheControl: "no-store"` when the page view depends on the visitor: an app with per-request cargo (`runtime`, `inline`) or cargo given with [`Mariner::cargo()`](#cargo-from-the-backend), a canary, or an override. The page then gets `Cache-Control: no-store, private`, since a cached copy would carry one visitor's cargo or canary side to others. With `no-cache`, the page's own `Cache-Control` stays as it is. A [streamed](#streamed-mode) page is always `no-store, private`: its headers go out before any answer.

A cached page keeps working after a deploy, as long as you [keep the releases](./backends#caching) it names. When the `cache.headers` middleware computes an `ETag`, list it before `mariner` (`->middleware(['cache.headers:etag', 'mariner'])`). The middleware listed first runs last on the response, so the `ETag` is computed from the rendered page.

### Proxy Mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://laravel.internal --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the package renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`. On such a request (or on every request with `MARINER_PROXY=true`) the middleware and the helper change what they do:

- **The middleware** makes no call and does not stream. The page keeps its `ssr` islands as Blade wrote them, and gets the cargo scripts of [`Mariner::cargo()`](#cargo-from-the-backend) before `</head>`, which Mariner takes as the page view's cargo.
- **The response** tells Mariner how to send the page, from the route's parameters and the config, unless it set them itself: `Mariner-Stream` (`buffered`, `in-order` or `any-order`), `Mariner-Base` (`mariner:/shop`, else `MARINER_BASE`) and, with `MARINER_ISLAND_REDIRECTS`, `Mariner-Island-Redirects: 1`. So `->middleware('mariner:/shop,in-order')` is streamed in order behind Mariner too.
- **`Mariner::island()`** writes the island's tag with `ssr` and its fallback, after the app's cargo script when the page has none yet, for Mariner to render.
- **No seed and no `no-store`**: Mariner draws the canary seed and decides the page's `Cache-Control`.

`MARINER_RENDER_URL` may stay set: a request that did not come through Mariner (a health check, a test) still renders through the service.

### Mariner in Front in Development

`sail dev --proxy` puts the dev server in front of your Laravel app, as `sail serve --proxy` does in production ([Mariner in Front of the Site](./proxy#in-development-sail-dev-proxy)). Open the dev server's port instead of Laravel's:

```bash
php artisan serve --port 8000
npx sail dev --proxy http://localhost:8000 --rootBase cdn --port 3000   # open http://localhost:3000
```

Every path outside `/{rootBase}/` goes to Laravel with `Mariner-Proxy: 1`, so the package runs in [proxy mode](#proxy-mode) with no setting. `sail dev` renders the islands through the apps' Vite servers, buffered or streamed as the route's `Mariner-Stream` says.

The page and `sail dev`'s files are then on one origin: load the dev import map and the island runtime root-relative, under the root base. Vite's client and hot updates work on the page as on a preview page.

```blade
@env('local')
  <script src="/cdn/importmap.js"></script>
  <script type="module" async src="/cdn/mariner-island.js"></script>
@endenv
```

### Connections to the Service

On PHP 8.5 or later, the calls reuse their connections to the render service. Each PHP-FPM child keeps a persistent curl share (`curl_share_init_persistent`) with its connections, DNS lookups and TLS sessions for as long as it lives, and every call goes through it: the page's call, the calls per microfrontend and the streamed ones. A child connects on its first call (with `MARINER_CALLS=app`, once for each call it sends at the same time), then reuses the connection.

- A connection idle for more than 4 seconds is not reused, which keeps it under `sail serve`'s idle close (about 6 seconds).
- A busy one is replaced after a minute, so a load balancer in front of several instances spreads the children again.
- A connection the service closed in the meantime (a restart, a deploy) does not fail the page. curl checks a kept connection before it uses it, and sends the call again on a new one when a kept one closes before answering.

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

### Over a Unix Socket

Set `MARINER_RENDER_SOCKET` ([what it does](./backends#over-a-unix-socket)). Every call goes to the socket: the page's call, the calls per microfrontend, the streamed ones and the pipe.

- PHP-FPM's user needs write permission on the socket file: run it in the group of `sail serve`'s user.
- On PHP 8.5 the connections are kept, as over TCP ([above](#connections-to-the-service)). Without that a socket still helps: it has no ports to run out of.
- PHP's curl cannot set a socket's buffers, so `MARINER_RENDER_SOCKET_BUFFER` does nothing here. Mariner raises its own end ([`--socket-buffer`](/api/cli/serve#unix-socket)), which is enough: without it, PHP spent 3.2% more CPU per page on macOS, and 6.1% more when streaming in order.

A socket is not faster than TCP: on macOS neither the page's times nor the CPU changed. Use it for the file permissions and to save ports.

### The Autoloader

Install with Composer's optimized class map in production:

```bash
composer install --optimize-autoloader --no-dev
```

Laravel then finds its classes, this package's among them, without looking for their files. In Mariner's bench (the same nginx and PHP-FPM) it took about 27% off PHP's CPU per page view.

### Faking Streamed and Piped Pages

In streamed mode the calls ask for NDJSON. Fake the start line, one line per app, then the end line, with `Content-Type: application/x-ndjson`, and read the page with `streamedContent()`. In any order a page writes each app line's `markup`. In order, it writes each island from the line's `islands` (matched by `id`: `html`, `attributes`) and its `head`:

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

With the [pipe form](#the-pipe-form) the call goes to the page endpoint, the render URL's sibling. Fake it with the page Mariner would answer, as HTML. A streamed answer comes whole from the fake, and `streamedContent()` reads it:

```php
Http::fake([str_replace('/render', '/page', config('mariner.url')) => Http::response(
    '<!doctype html><html><head></head><body><mariner-island name="catalog" ssr src="/cdn/catalog/navigator-x.js"><ul>…</ul></mariner-island></body></html>',
    200,
    ['Content-Type' => 'text/html; charset=utf-8', 'Cache-Control' => 'no-cache'],
)]);
```

### The Package's Preview Page

The repository has a Laravel page to try this with, no Laravel app needed: Orchestra Testbench's workbench in `integrations/laravel`. To run it:

```bash
node packages/mariner/bin/index.mjs dev --all --port 3100   # from the repository's root
cd integrations/laravel && composer install && composer preview   # http://localhost:8090
```

It renders the playground's `ssr` fleet (tides, logbook, buoy) through `sail dev` and gives buoy its cargo with `Mariner::cargo()`. Next to them, Harbor's `promo` is written with `'client'`: the middleware leaves its island out of every call, and its app starts in the browser.

- `/` is buffered, `/stream` streamed in any order and `/in-order` in order.
- Its form changes buoy's cargo, gives buoy its own `cargo.js` back, makes one call per app, or renders in the browser only.
- A table under the islands shows, per app, where its cargo came from (the script in the page or a request its code made), and whether its island hydrated.

The page is `workbench/routes/web.php` and `workbench/resources/views/mariner-preview.blade.php`. `testbench.yaml` names `sail dev`'s URLs.

To try [Mariner in front](#mariner-in-front-in-development) instead, start `sail dev` with `--proxy` and open its port:

```bash
cd integrations/laravel && composer preview                                                    # Laravel on 8090
node packages/mariner/bin/index.mjs dev --all --proxy http://localhost:8090 --rootBase mariner --port 3200   # from the root
```

`http://localhost:3200/` is the same page with `sail dev` in front. Laravel answers each mode's page whole, with the cargo scripts and `Mariner-Stream`. `sail dev` renders, streams and serves the scripts, which the page then loads from `/mariner/` on its own origin (`MARINER_PREVIEW_ROOT` for another root base). The page's texts say which way it runs.
