# Mariner for Go

Mariner islands in Go pages: `html/template` functions that write the island tags and an app's cargo script, and a
`net/http` middleware that sends each page holding islands to Mariner's page endpoint
(`POST /{rootBase}/_mariner/page`), which renders its `ssr` islands on the server.

Server rendering is **experimental**, and so is this module. Guide: [docs/guide/go.md](../../docs/guide/go.md).
Module `github.com/xenossolitarius/mariner/integrations/go`, package `mariner`: Go 1.22+, the standard library only.
Not tagged yet: `go get github.com/xenossolitarius/mariner/integrations/go@main` takes a commit (a pseudo-version),
or a `replace` directive in your `go.mod` points at a checkout.

## Templates

```go
page := template.Must(template.New("page").Funcs(mariner.FuncMap()).ParseFiles("page.html"))
```

```html
{{ marinerCargo "cart" .CartCargo .Nonce }}

{{ marinerIsland "cart" .Cart "id" "cart" "fallback" "Loading…" }}

{{ marinerIslandStart "cart" .Cart "loading" "visible" }}<p>Loading…</p></mariner-island>
```

`marinerIsland name props options…` writes
`<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart">Loading…</mariner-island>`: `ssr` first
(`"ssr" false` for a client-only island), the props (a map or a struct that encodes as a JSON object; `nil` for none)
in the attribute, HTML-escaped (`encoding/json` writes `<`, `>`, `&`, U+2028 and U+2029 as JSON escapes). The options
are names and values: `fallback` (a string is escaped, a `template.HTML` written as it is), `id`, `src`, `loading`,
`timeout`, `ssr`, any other name an extra attribute (`"class" "wide"`, `"hidden" true`). `marinerIslandStart` writes
the start tag only: the template writes the fallback and `</mariner-island>`. `marinerCargo app data [nonce]` writes
the app's cargo for this page view as `<script type="application/json" data-mariner="cargo" data-app="cart">`, `<` as
a JSON escape. From Go: `mariner.Island`, `mariner.IslandStart` (with `mariner.IslandOptions`) and `mariner.Cargo`.

## The middleware

```go
mux := http.NewServeMux()
// … your routes
log.Fatal(http.ListenAndServe(":8080", mariner.New(mariner.ConfigFromEnv()).Handler(mux)))
```

It holds a `200` HTML response (`text/html`, or no type) to a request that is not `HEAD`, not compressed, not an
attachment and not a file (`http.ServeContent` and `http.FileServer` send `Accept-Ranges`) until the handler returns;
a handler that flushes streams on, and so does a body past 8 MiB. When the page holds `<mariner-island`, it pipes it
through the page endpoint: the page's bytes as the call's body, the request's URL (`Mariner-Url`), the forwarded
headers as they are, the page's `Cache-Control`, `Content-Security-Policy` and `Vary` (`Mariner-Page-*`), the page base
(`Mariner-Base`) and the stream mode (`Mariner-Stream`) as headers, and copies the answer, the page itself, to the
browser as it arrives: its `Cache-Control`, its `Vary` names added to the page's, its cookies after the page's own,
`X-Accel-Buffering`, its `Content-Length` when buffered; streamed (`MARINER_STREAM`: `in-order`, `any-order`) each part
flushed as it comes. Any failure before the answer's first byte (no URL, the network, the timeout, a status other than
`200`, an answer that is not a page) sends the page as it was, every `<mariner-island ssr ` made `<mariner-island `,
so those islands mount in the browser, and logs one warning (`slog`). After it the answer is the page: one that breaks
off leaves it cut short and the response aborted.

The pipe is the default. With `MARINER_PAGE_FORM=json` (`Config.Form = mariner.FormJSON`) it posts the page in the
endpoint's JSON form instead: the page in `html`, the request, the page's headers and the base in the JSON; the
answer's `html` sent with its `Content-Length`, its `headers` and `cookies` applied, each island's `error` logged; the
timeout the deadline for the whole answer. It fits a backend that wants each island's result as data
(`PageClient.Post`: `Islands` with `Error` and `Cached`, `Rendered`) or whose calls pass a WAF or proxy that refuses
HTML request bodies. It is buffered only: a streamed `MARINER_STREAM` is logged once and ignored.

With Mariner in front (`sail serve --proxy`: the request's `Mariner-Proxy` header, or `MARINER_PROXY`) it calls nothing
and adds `Mariner-Base` when one is configured.

## Configuration

| Environment              | `mariner.Config` | Default                                                      |
| ------------------------ | ---------------- | ------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `URL`            | none: nothing rendered, the islands mount in the browser     |
| `MARINER_RENDER_SECRET`  | `Secret`         | none (`Authorization: Bearer …` when set)                    |
| `MARINER_RENDER_TIMEOUT` | `Timeout`        | `1.5` seconds                                                |
| `MARINER_BASE`           | `Base`           | none: the page base of the apps' routes                      |
| `MARINER_STREAM`         | `Stream`         | buffered; `in-order`, or `any-order` (`true`): streamed      |
| `MARINER_PAGE_FORM`      | `Form`           | `pipe`; `json`: the JSON form (buffered only)                |
| `MARINER_PROXY`          | `Proxy`          | off: Mariner in front for every request                      |
|                          | `ForwardHeaders` | `cookie`, `mariner-release`, `accept-language`, `user-agent` |
|                          | `ForwardCookies` | nil: every cookie of the `Cookie` header                     |

`ConfigFromEnv()` reads the environment; change the fields after it. The timeout is the deadline for the answer's first
byte (the JSON form: the whole answer). `MARINER_PAGE_FORM` other than `pipe` or `json` is the pipe, with one warning.
`MARINER_RENDER_URL` is the render endpoint
(`http://localhost:3000/mariner/_mariner/render`); the page endpoint is its sibling, `…/_mariner/page`.

## Tests

```bash
go test ./...
```

The unit tests run against `integrations/fixtures/page-endpoint.mjs` (Node; skipped without it). `integration_test.go`
runs against a real endpoint when `MARINER_RENDER_URL` is set (`MARINER_TEST_APP`, default `tides`).
