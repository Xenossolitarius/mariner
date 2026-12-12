# Go

::: warning Experimental
The Go module is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Go 1.27 and declares Go 1.22 and later.
:::

The `mariner` package puts server-rendered apps in the pages of any `net/http` server: the standard `ServeMux`, chi, gorilla/mux, and Echo or Gin through their `net/http` adapters. `html/template` functions write the island tags, and a middleware sends each finished page to Mariner and passes its answer on to the browser.

This page has what is particular to Go. [From Your Backend](./backends) has what every language shares: how it works, what each setting does, streamed pages, and what happens when something fails.

```html
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  {{ marinerIsland "catalog" .Catalog "id" "catalog-1" "fallback" "Loading…" }}
</body>
```

## What you need

- Go 1.22 or later. The module uses only the standard library.
- Apps built for the server, a Mariner server and the island runtime ([What You Need](./backends#what-you-need)).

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

`mariner.ConfigFromEnv()` reads the environment into a `mariner.Config`. Change its fields after it:

```go
config := mariner.ConfigFromEnv()
config.Base = "/shop"
config.ForwardCookies = []string{"mariner_seed", "mariner_release"}
```

What each setting does, and its default, is on [From Your Backend](./backends#settings).

| Environment                    | `mariner.Config`                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `URL`                                                                             |
| `MARINER_RENDER_SECRET`        | `Secret`                                                                          |
| `MARINER_RENDER_TIMEOUT`       | `Timeout`                                                                         |
| `MARINER_STREAM`               | `Stream`: `mariner.StreamInOrder` and the others                                  |
| `MARINER_BASE`                 | `Base`                                                                            |
| `MARINER_ISLAND_REDIRECTS`     | `IslandRedirects`                                                                 |
| `MARINER_PROXY`                | `Proxy`                                                                           |
| `MARINER_PAGE_FORM`            | `Form`: `mariner.FormJSON` for the JSON form                                      |
| `MARINER_RENDER_SOCKET`        | `Socket`                                                                          |
| `MARINER_RENDER_SOCKET_BUFFER` | `SocketBuffer`, in bytes: `0` the default, `mariner.SocketBufferOff` the system's |
| none                           | `ForwardHeaders`: the headers to [forward](./backends#what-is-forwarded)          |
| none                           | `ForwardCookies`: the cookies to forward, all of them when nil                    |

### Over a Unix socket

Set `MARINER_RENDER_SOCKET` ([what it does](./backends#over-a-unix-socket)). The calls share one transport per socket, with `http.DefaultTransport`'s settings. `mariner.SocketTransport(path)` gives you that transport for calls of your own.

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

`marinerCargo app data [nonce]` writes an app's [cargo from the backend](./ssr-cargo) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. Mariner sends it to the app's render, and the browser's code reads the same script.

From Go code, `mariner.Island(name, props, mariner.IslandOptions{…})`, `mariner.IslandStart` and `mariner.Cargo(app, data, nonce)` return the same `template.HTML`.

## The middleware

```go
mux := http.NewServeMux()
mux.HandleFunc("GET /product/{id}", product)

handler := mariner.New(mariner.ConfigFromEnv()).Handler(mux)
log.Fatal(http.ListenAndServe(":8080", handler))
```

Wrap your router with it, inside any compression middleware (chi's `middleware.Compress`, `gziphandler`). It holds what a handler writes until the handler returns. [Which pages it renders](./backends#how-it-works) and what it changes on the response is the same for every backend. These go out as the handler writes them:

- `http.ServeContent` and `http.FileServer` (they send `Accept-Ranges`)
- a response the handler flushes (`http.Flusher`, `http.ResponseController`): what was held goes out, and the rest streams
- a page past 8 MiB, the most Mariner takes

`http.ResponseController` still reaches the server's writer (deadlines, `Hijack`). When the visitor leaves, the call to Mariner ends: it is made with the request's context.

### Streamed pages

Set `MARINER_STREAM`, or `config.Stream = mariner.StreamInOrder` ([the two orders and what they cost](./backends#streamed-pages)). The middleware flushes each part to the browser as it comes.

## Good to know

- **The page's URL** is the request's: the scheme from `r.TLS`, then `r.Host`, the path and the query. Behind a load balancer that ends TLS, give the URL the visitor asked for:

  ```go
  middleware := mariner.New(config)
  middleware.RequestURL = func(r *http.Request) string {
    return "https://shop.example" + r.URL.RequestURI()
  }
  ```

- **CSP:** set the `Content-Security-Policy` header before the handler writes, as CSP middlewares do. Give `marinerCargo` the same nonce.
- **An `ETag`** your handler sets is the page's before Mariner rendered it. Compute one in a middleware outside Mariner's.
- **Warnings** go to `slog.Default()`, or to the `Logger` of `middleware.Pages`.
- **When Mariner stops halfway**, the response is aborted with `http.ErrAbortHandler`, as `httputil.ReverseProxy` does it.
- **Character sets:** UTF-8 and ISO-8859-1. A page in another one is left to the browser.

## Calling Mariner yourself

For a server that makes its pages another way, without the middleware:

| Call                                             | What you get                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `mariner.Pages.Write(ctx, w, page, url, header)` | The page written to `w`, with everything the middleware does, [an island's redirect](./backends#an-island-s-redirect) too |
| `mariner.Pages.Render(…)`                        | The page's bytes, read whole                                                                                              |
| `mariner.PageClient`'s `Pipe`                    | Mariner's answer alone, its body unread                                                                                   |
| `mariner.PageClient`'s `Post`                    | The [JSON form](./backends#the-json-form)'s answer, as a `mariner.PageAnswer`                                             |

## In development

```bash
MARINER_RENDER_URL=http://localhost:3000/cdn/_mariner/render MARINER_RENDER_TIMEOUT=6 go run .
```

Your pages then render the apps from their source. The timeout is longer because `sail dev` takes up to 5 seconds, an app's first render the longest. In the layout, load `sail dev`'s scripts while you develop ([why](./backends#while-you-develop)):

```html
{{ if .Dev }}
<script src="http://localhost:3000/cdn/importmap.js"></script>
<script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
{{ else }}
<script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
{{ end }}
```

## Limits

- UTF-8 and ISO-8859-1 pages only.
- The module is not tagged yet ([Install](#install)).
- What every backend shares: [Limits](./backends#limits).
