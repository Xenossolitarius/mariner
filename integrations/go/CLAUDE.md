# integrations/go (Mariner for Go)

The Go module that renders Mariner islands in `net/http` pages through the page endpoint (`POST /{rootBase}/_mariner/page`, answered where the render endpoint is: `sail serve --render`, `createMarinerHandler({ render })`, the Nitro module, `sail dev`). Server rendering is **experimental**, and so is this module. User guide: `docs/guide/go.md`; the contract is the page endpoint's (the guide's "The page endpoint" section).

Not a pnpm workspace and not tagged for the Go module proxy (module `github.com/xenossolitarius/mariner/integrations/go`, package `mariner`; a tag would be `integrations/go/vX.Y.Z`). Go 1.22+ (`go.mod`), the standard library only; developed with Go 1.27 from Homebrew. `gofmt` formats it (tabs: Go's own style, not the repo's `.editorconfig`). CI: the `go` job of `.github/workflows/integrations.yml`.

## Files

- `config.go`: `Config` (`URL`, `Secret`, `Timeout`, `Base`, `Proxy`, `ForwardHeaders` (nil: the default ones), `ForwardCookies` nil for all), `ConfigFromEnv()` with the Laravel package's names (`MARINER_RENDER_TIMEOUT`: a bad value `DefaultTimeout`; `MARINER_PROXY`: `1`, `true`, `on`, `yes`), `PageURL()` (the trailing `/render` replaced with `/page`; "" otherwise: a failure), `Forwarded(http.Header)` (names lower case; several `Cookie` fields joined with `; `)
- `html.go`: `Island`/`IslandStart(name, props, IslandOptions)` (`ssr` first, `name`, `props` (`encoding/json`, which writes `<`, `>`, `&`, U+2028/U+2029 as escapes; a JSON object or an error; nil or `null` none) then HTML-escaped, `id`, `src`, `loading`, `timeout`, the extra `Attributes` (names checked, the helper's own skipped, `true` or "" the name alone)), `Cargo(app, data, nonce)` (as `embeddedCargo`), `Escape`, `PropsJSON`; `FuncMap()`: `marinerIsland`, `marinerIslandStart`, `marinerCargo` with options as names and values (a string `fallback` escaped, a `template.HTML` one as it is)
- `client.go`: `PageClient.Post(ctx, PagePayload)` (its own `http.Client`, no redirects; the timeout a context deadline over the whole call, the answer read whole; the page encoded with `SetEscapeHTML(false)`; `Authorization: Bearer`; a non-200 a `PageEndpointError` with the answer's `error`), `ParsePageAnswer` (`html` a string, `headers` strings, `cookies` strings, `islands` objects: else `PageEndpointError`)
- `pages.go`: `Pages`, the core: `IsPage` (not `HEAD`, `200`, HTML or no type, not an attachment, not compressed, no `Accept-Ranges` but `none`), `IsHTML`, `Proxied`, `ForProxy`, `Render(ctx, body, header, url, request)` (no `<mariner-island` in any case: nothing sent; the page decoded with its charset: UTF-8 and US-ASCII, ISO-8859-1, any other a failure (the standard library has no other); the payload; the answer applied to `header`: `Cache-Control` replaced, `Vary` merged (`MergedVary`), `Set-Cookie` added, `Content-Length`; written back in the page's charset, characters it lacks as references; the islands with an `error` one warning line; any failure `WithoutSSR` and one warning through `Logger`, default `slog.Default()`)
- `middleware.go`: `New(config)`, `Middleware.Handler(next)`, `RequestURL` (default: the scheme from `r.TLS`, `r.Host`, `r.URL.RequestURI()`). `heldWriter` decides at the first `WriteHeader`, `Write`, `Flush` or `ReadFrom` (a 1xx status passes first); holds a page until the handler returned, then renders it with `r.Context()` and writes it with `Content-Length`; a `Flush` (also through `http.ResponseController`) or a body past `MaxHeld` (8 MiB, the endpoint's own limit) releases what it held and passes the rest; `Unwrap` for `http.ResponseController` (deadlines, `Hijack`); `ReadFrom` keeps sendfile for what passes. `proxyWriter` adds `Mariner-Base` before the header goes out; `HEAD` passes untouched

## Tests

```bash
go test ./...     # 25 tests (34 with the failures' subtests), 1 skipped without MARINER_RENDER_URL
```

`fixture_test.go` starts `integrations/fixtures/page-endpoint.mjs` once (`NODE`, else `node` on the `PATH`; a test skips without it) and stops it in `TestMain`, reads its echo, and has `warnings` (a `slog.Handler` keeping its messages). `html_test.go` (7): the tag and the script, quotes, `<`, `>`, `&`, `</script`, U+2028/U+2029, non-ASCII read back, extra attributes, props a JSON object, the template functions in `html/template`. `pages_test.go` (13): the answer applied, what a call sends, configurable forwarding, props and cargo read back by the fake, the islands' warning, no call without an island, proxy mode, which responses are pages, `Vary`, nine failures (no URL, a URL not ending `/render`, a closed port, a 500, bad JSON, an answer without `html`, a wrong secret, a bad base, a charset it cannot read), the timeout (within 1.2 s), a Latin-1 page, the config. `middleware_test.go` (5): an `httptest` server: a template page rendered (and an untyped one after a `103`), the visitor's URL given, what passes (a flushed page, `http.ResponseController`'s flush, `http.FileServer`, `http.ServeContent`, a 404, JSON, a page past 8 MiB, `HEAD`), proxy mode, a failure. `integration_test.go`: against a real endpoint when `MARINER_RENDER_URL` is set (`MARINER_TEST_APP`, default `tides`).

## Rules

- Never take the page down: `Pages.Render` never fails.
- Escape as `docs/guide/islands.md` says; `html_test.go` checks the read-back.
- The standard library only: no `golang.org/x/…` (which is why only UTF-8 and ISO-8859-1 pages are read).
- A change to the page endpoint's JSON changes `ParsePageAnswer`, `Pages.Render`, the fixture and every other package.
