# Go

The `mariner` package puts the apps you built with Mariner on the pages of your Go server, with their HTML already in the page. It works with any `net/http` server: the standard `ServeMux`, chi, gorilla/mux, and Echo or Gin through their `net/http` adapters.

An `html/template` function writes a tag where an app goes. A middleware sends each finished page to a Mariner server, which fills in the tags.

<Diagram label="Your template writes the tags with marinerIsland. The middleware holds the finished page and sends it to a Mariner server, which renders the apps and sends the page back with their HTML in it.">
  <Flow>
    <Box title="Your template" note="marinerIsland writes the tag" />
    <Arrow label="the page" />
    <Box title="The middleware" note="holds the page" />
    <Arrow both label="apps’ HTML" />
    <Box kind="mariner" title="A Mariner server" note="renders the apps" />
  </Flow>
</Diagram>

The template functions, and the middleware around your router:

```go
var page = template.Must(template.New("shop.html").Funcs(mariner.FuncMap()).ParseFiles("shop.html"))

func shop(w http.ResponseWriter, r *http.Request) {
  page.Execute(w, map[string]any{"Catalog": map[string]any{"category": r.PathValue("category")}})
}

func main() {
  mux := http.NewServeMux()
  mux.HandleFunc("GET /shop/{category}", shop)

  handler := mariner.New(mariner.ConfigFromEnv()).Handler(mux)
  log.Fatal(http.ListenAndServe(":8080", handler))
}
```

The tag, in the template:

```html
<!-- shop.html -->
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  {{ marinerIsland "catalog" .Catalog "fallback" "Loading…" }}
</body>
```

And where Mariner is, in the environment:

```bash
MARINER_RENDER_URL=https://mariner.internal/cdn/_mariner/render
MARINER_RENDER_SECRET=…
```

This page has what is particular to Go. [From Your Backend](./backends) explains how it works, what each setting does, and what happens when something fails.

::: warning Experimental
The Go module is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Go 1.27 and declares Go 1.22 and later.
:::

## What You Need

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

## The Template Functions

`mariner.FuncMap()` gives `html/template` (and `text/template`) the functions. Add it before you parse:

```go
page := template.Must(template.New("page.html").Funcs(mariner.FuncMap()).ParseFiles("page.html"))
```

Then, in the template:

```html
{{ marinerIsland "cart" .Cart "id" "cart" "loading" "visible" "class" "wide" "fallback" "Loading your cart…" }}
```

- **The second argument** is the app's props: a map or a struct that encodes as a JSON object, `nil` for none.
- **What follows** are names and values. `id`, `loading` and the others become the [island's attributes](./islands#all-attributes).
- **`"fallback"`** shows until the app has its HTML, and again if it fails. A string is escaped, a `template.HTML` written as it is.
- **`"ssr" false`** leaves an app to the browser: `marinerIsland "reviews" nil "ssr" false`.

For a fallback with markup in it, `marinerIslandStart` writes the start tag only, and your template the rest:

```html
{{ marinerIslandStart "cart" .Cart "id" "cart" }}<p>Loading your cart…</p></mariner-island>
```

`marinerCargo` gives an app [its data](./backends#giving-an-app-its-data) for this page view:

```html
{{ marinerCargo "cart" .CartCargo .Nonce }}
```

## The Middleware

```go
handler := mariner.New(mariner.ConfigFromEnv()).Handler(mux)
```

Wrap your router with it, inside any compression middleware (chi's `middleware.Compress`, `gziphandler`). It holds what a handler writes until the handler returns.

It renders [the pages your handlers send whole](./backends#which-pages-are-rendered). These go out as the handler writes them:

- `http.ServeContent` and `http.FileServer` (they send `Accept-Ranges`)
- a response the handler flushes (`http.Flusher`, `http.ResponseController`): what was held goes out, and the rest streams
- a page past 8 MiB, the most Mariner takes

`http.ResponseController` still reaches the server's writer (deadlines, `Hijack`). When the visitor leaves, the call to Mariner ends: it is made with the request's context.

## In Development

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

### Behind a Load Balancer

The apps get the page's URL from the request: the scheme from `r.TLS`, then `r.Host`, the path and the query. When a load balancer ends TLS, give the URL the visitor asked for:

```go
middleware := mariner.New(config)
middleware.RequestURL = func(r *http.Request) string {
  return "https://shop.example" + r.URL.RequestURI()
}
```

## Limits

- UTF-8 and ISO-8859-1 pages only.
- The module is not tagged yet ([Install](#install)).
- What every backend shares: [Limits](./backends#limits).

## Advanced

### The Helpers in Detail

```txt
marinerIsland name props options…
marinerIslandStart name props options…
marinerCargo app data [nonce]
```

- `encoding/json` writes the props, with `<`, `>`, `&`, U+2028 and U+2029 as JSON escapes.
- The other options are written as attributes, in order. `true` or `""` writes the name alone, `false` and `nil` nothing.
- From Go code, `mariner.Island(name, props, mariner.IslandOptions{…})`, `mariner.IslandStart` and `mariner.Cargo(app, data, nonce)` return the same `template.HTML`.

[What the Helpers Write](./backends#what-the-helpers-write) has the rest.

### Streamed Pages

Set `MARINER_STREAM`, or `config.Stream = mariner.StreamInOrder` ([the two orders](./backends#streamed-pages)). The middleware flushes each part to the browser as it comes.

### Over a Unix Socket

Set `MARINER_RENDER_SOCKET` ([what it does](./backends#over-a-unix-socket)). The calls share one transport per socket, with `http.DefaultTransport`'s settings. `mariner.SocketTransport(path)` gives you that transport for calls of your own.

### Good to Know

- **CSP:** set the `Content-Security-Policy` header before the handler writes, as CSP middlewares do. Give `marinerCargo` the same nonce.
- **An `ETag`** your handler sets is the page's before Mariner rendered it. Compute one in a middleware outside Mariner's.
- **Warnings** go to `slog.Default()`, or to the `Logger` of `middleware.Pages`.
- **When Mariner stops halfway**, the response is aborted with `http.ErrAbortHandler`, as `httputil.ReverseProxy` does it.
- **Character sets:** UTF-8 and ISO-8859-1. A page in another one is left to the browser.

### Calling Mariner Yourself

For a server that makes its pages another way, without the middleware:

| Call                                             | What you get                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `mariner.Pages.Write(ctx, w, page, url, header)` | The page written to `w`, with everything the middleware does, [an island's redirect](./backends#an-island-s-redirect) too |
| `mariner.Pages.Render(…)`                        | The page's bytes, read whole                                                                                              |
| `mariner.PageClient`'s `Pipe`                    | Mariner's answer alone, its body unread                                                                                   |
| `mariner.PageClient`'s `Post`                    | The [JSON form](./backends#the-json-form)'s answer, as a `mariner.PageAnswer`                                             |
