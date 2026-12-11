# Go

::: warning Experimental
The Go module is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Go 1.27 and declares Go 1.22 and later.
:::

The `mariner` package puts server-rendered Mariner islands in Go pages: any `net/http` server (the standard `ServeMux`, chi, gorilla/mux, Echo or Gin through their `net/http` adapters). `html/template` functions write the islands, and a middleware sends each finished page to Mariner's page endpoint in one call. The page then goes out with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

```html
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  {{ marinerIsland "catalog" .Catalog "id" "catalog-1" "fallback" "Loading…" }}
</body>
```

```html
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
  <link rel="stylesheet" href="https://cdn.example.com/cdn/catalog/style-Vb2kq0sT.css" data-mariner-css="catalog" />
</head>
<body>
  <mariner-island ssr name="catalog" props='{"category":"boots"}' id="catalog-1" src="…/catalog/navigator-Hk3xQ9aB.js">
    <ul class="products">
      …
    </ul>
  </mariner-island>
</body>
```

## What you need

- Go 1.22 or later. The module uses the standard library only (`net/http` for the call, `log/slog` for its warnings).
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), served by `sail serve --render` (or `createMarinerHandler({ render })`, the Nitro module with `render`), with `SAIL_RENDER_SECRET` set. Your server calls it, so it can be on an internal address. `--render-origin` is the origin the browser loads the build from.
- The island runtime on the page (`mariner-island.js` from the build, [Islands](./islands)).

## Install

The module lives in the Mariner repository, in `integrations/go/`, and is not tagged yet. Until it is, take a commit (a pseudo-version):

```bash
go get github.com/xenossolitarius/mariner/integrations/go@main
```

or point a `replace` directive at a checkout:

```txt
// go.mod
require github.com/xenossolitarius/mariner/integrations/go v0.0.0
replace github.com/xenossolitarius/mariner/integrations/go => ../mariner/integrations/go
```

The package is `mariner`.

## Configuration

`mariner.ConfigFromEnv()` reads the environment's variables into a `mariner.Config`; change its fields after it:

```go
config := mariner.ConfigFromEnv()
config.Base = "/shop"
config.ForwardCookies = []string{"mariner_seed", "mariner_release"}
```

| Environment              | `mariner.Config` | Default                                                            |
| ------------------------ | ---------------- | ------------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `URL`            | none: nothing rendered, the islands mount in the browser           |
| `MARINER_RENDER_SECRET`  | `Secret`         | none (`Authorization: Bearer …` when set)                          |
| `MARINER_RENDER_TIMEOUT` | `Timeout`        | `1.5` seconds                                                      |
| `MARINER_BASE`           | `Base`           | none: the page base of the apps' routes                            |
| `MARINER_PROXY`          | `Proxy`          | off (`1`, `true`, `on`, `yes`): Mariner in front for every request |
|                          | `ForwardHeaders` | `cookie`, `mariner-release`, `accept-language`, `user-agent`       |
|                          | `ForwardCookies` | nil: every cookie of the `Cookie` header                           |

`MARINER_RENDER_URL` is the render endpoint, `https://mariner.internal/cdn/_mariner/render`; the module calls its sibling, the page endpoint `…/_mariner/page`.

## The template functions

`mariner.FuncMap()` gives `html/template` (and `text/template`) three functions:

```go
page := template.Must(template.New("page.html").Funcs(mariner.FuncMap()).ParseFiles("page.html"))
```

```html
{{ marinerCargo "cart" .CartCargo .Nonce }}

{{ marinerIsland "cart" .Cart "id" "cart" "loading" "visible" "class" "wide" "fallback" "Loading your cart…" }}

{{ marinerIslandStart "cart" .Cart "id" "cart" }}<p>Loading your cart…</p></mariner-island>

{{ marinerIsland "reviews" nil "ssr" false }}
```

`marinerIsland name props options…` writes the island's tag with `ssr` first, then `name`, `props`, `id`, `src`, `loading`, `timeout` and the other options as attributes, in order (`true` or `""` writes the name alone, `false` and `nil` nothing). The options are names and values. The props are a map or a struct that encodes as a JSON object (`nil` for none); `encoding/json` writes `<`, `>`, `&`, U+2028 and U+2029 as JSON escapes, and the JSON is HTML-escaped in the attribute ([From a Server Template](./islands#from-a-server-template)). `fallback` is the fallback: a string is escaped, a `template.HTML` written as it is. `marinerIslandStart` writes the start tag only, so the template writes the fallback and `</mariner-island>` itself. `"ssr" false` writes a client-only island.

`marinerCargo app data [nonce]` writes an app's [cargo from the backend](./server-rendering#cargo-from-the-backend) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. Mariner sends it to the app's render, and the browser's code reads the same script.

From Go code, `mariner.Island(name, props, mariner.IslandOptions{…})`, `mariner.IslandStart` and `mariner.Cargo(app, data, nonce)` return the same `template.HTML`.

## The middleware

```go
mux := http.NewServeMux()
mux.HandleFunc("GET /product/{id}", product)

handler := mariner.New(mariner.ConfigFromEnv()).Handler(mux)
log.Fatal(http.ListenAndServe(":8080", handler))
```

Wrap your router (inside any compression middleware: chi's `middleware.Compress`, `gziphandler`). The middleware looks at each response. A `200` HTML response (`text/html`, or no type) to a request that is not `HEAD`, not compressed, not an attachment and not a file is the page: it holds what the handler writes until the handler returns. When the page holds `<mariner-island`, the middleware posts it to the page endpoint in one call, within the timeout, and sends what the endpoint answers:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`, its `Content-Length` set;
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own.

What is not a page goes out as the handler wrote it: another status or type, `http.ServeContent` and `http.FileServer` (they send `Accept-Ranges`), a response the handler flushes (`http.Flusher`, `http.ResponseController`: what was held goes out and the rest streams), and a page past 8 MiB (the endpoint's own limit). The writer it gives the handler has `Unwrap`, so `http.ResponseController` reaches the server's (deadlines, `Hijack`). The call is made with the request's context: a visitor gone ends it.

The page's URL is the request's: the scheme from `r.TLS`, `r.Host` and the path and query. Behind a load balancer that terminates TLS, give the URL the visitor asked for:

```go
middleware := mariner.New(config)
middleware.RequestURL = func(r *http.Request) string {
  return "https://shop.example" + r.URL.RequestURI()
}
```

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`Config.Base`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

## What is forwarded

Each call sends the page's full URL and the request headers in `ForwardHeaders`:

| Header            | Why                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `cookie`          | The canary seed (`mariner_seed`) and the override cookie (`mariner_release`) choose each app's release |
| `mariner-release` | An override by header (`sail serve --overrides`)                                                       |
| `accept-language` | What the apps' `render()` may render by (its `request` has these headers)                              |
| `user-agent`      | The same                                                                                               |

The `Cookie` header goes as the browser sent it, your session cookie included. To send only Mariner's, set `config.ForwardCookies = []string{"mariner_seed", "mariner_release"}`. Never add `authorization`.

## Failures

A missing or wrong `MARINER_RENDER_URL`, a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not JSON of the right shape: the page goes out with its content as it was, and one warning is logged (`slog.Default()`, or the `Logger` of `middleware.Pages`). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the helper's exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser.

The timeout bounds the whole call: connecting, sending the page and reading the answer.

Pages are read in UTF-8 (or US-ASCII) and ISO-8859-1, the charsets of the `Content-Type` the standard library can read; a page in another charset is a failure, its islands left to the browser.

## CSP nonce

A `Content-Security-Policy` header on the response is sent with the call, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries its nonce. Set the header before the handler writes, as CSP middlewares do (they make the nonce, set the header and call the next handler), and the middleware reads it. Mariner's own scripts read the nonce from the page as described in [Content Security Policy](./csp). Give `marinerCargo` the same nonce.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)). An `ETag` your handler sets is the page's before Mariner rendered it; compute one in a middleware outside Mariner's.

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://go.internal:8080 --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the module renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the middleware makes no call, the page keeps its `ssr` islands as the template wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`) unless it has one. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint.

## In development

`sail dev` answers the page endpoint too ([The endpoint in `sail dev`](./server-rendering#the-endpoint-in-sail-dev)): point the module at it, and your pages render the apps from their sources.

```bash
MARINER_RENDER_URL=http://localhost:3000/cdn/_mariner/render MARINER_RENDER_TIMEOUT=6 go run .
```

The timeout is longer because `sail dev` takes up to 5 seconds, an app's first render the longest. In the layout, load `sail dev`'s `importmap.js` before the island runtime ([the dev import map](./dev-server#the-dev-import-map)):

```html
{{ if .Dev }}
<script src="http://localhost:3000/cdn/importmap.js"></script>
<script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
{{ else }}
<script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
{{ end }}
```

In `sail dev` each island's `src` is the app's dev `navigator.js`, the answer is always `no-store`, and no secret is checked.

## The page endpoint

The module is a helper and one call, the same in every language; this is the call.

`POST /{rootBase}/_mariner/page`, JSON in and out, answered where the render endpoint is (`sail serve --render`, `createMarinerHandler({ render })`, the Nitro module with `render`, `sail dev`), with its checks: `404` when off, `405`, `401` without the secret (`Authorization: Bearer …`), `413` past 8 MiB, `400` for a bad field, errors as `{ "error": "…" }`.

```json
{
  "html": "<!doctype html>…",
  "request": { "url": "https://shop.example/product/1", "headers": { "cookie": "…", "accept-language": "hr" } },
  "headers": { "cache-control": "private, max-age=60", "content-security-policy": "…", "vary": "Accept-Encoding" },
  "base": "/shop"
}
```

`html` is the page, `request` the visitor's request (header names lower case), `headers` the page's own response headers the answer depends on, `base` the page base. Mariner renders the page as the [proxy](./proxy) renders a buffered page: every `ssr` island (not `stream`, not `data-mariner-rendered`) in one render with the request, the base and the nonce, the page's cargo scripts as the call's cargo.

```json
{
  "html": "<!doctype html>… (the islands rendered, the head part in) …",
  "headers": { "cache-control": "no-store, private", "vary": "Cookie" },
  "cookies": ["mariner_seed=…; Path=/; SameSite=Lax; HttpOnly"],
  "islands": [{ "app": "cart", "id": "cart", "error": "…" }],
  "rendered": true
}
```

The module sends `html`, sets `cache-control`, adds `vary`'s names, appends `cookies`, and logs the `islands` with an `error`. `rendered: false`: nothing to render here, `html` is the page as sent. `mariner.PageClient` makes the call alone, for a server that builds its pages another way.

## Testing your app

Leave `MARINER_RENDER_URL` unset in tests: the middleware then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- Buffered: the page waits for the call, and a flushed response is not rendered; [Mariner in front](./proxy) streams.
- Islands do not nest: an island's content is its fallback or its HTML.
- A redirect while an app renders does not redirect the page: the island is left to the browser.
- UTF-8 and ISO-8859-1 pages only ([Failures](#failures)).
- The module is not tagged yet ([Install](#install)).
