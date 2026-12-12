# Phoenix

::: warning Experimental
The Elixir package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Elixir 1.20 on OTP 29, Phoenix 1.8, LiveView 1.2 and Plug 1.20, and declares Elixir 1.18 and later.
:::

`mariner_fe` puts server-rendered Mariner islands in Phoenix pages, and in any Plug app's. HEEx function components write the islands, and a plug pipes each finished page through Mariner's page endpoint: one call that sends the page as it is and copies Mariner's answer to the browser as it arrives. The page then goes out with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

```heex
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  <.mariner_island name="catalog" props={%{category: @category}} id="catalog-1">
    <p>Loading…</p>
  </.mariner_island>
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

- Elixir 1.18 or later (the package encodes with Elixir's `JSON`); Phoenix 1.7 or 1.8 with LiveView 1.x for the components, any Plug app for the plug. The call goes through [Finch](https://hex.pm/packages/finch) (HTTP/1.1 on Mint), a dependency of the package: it hands each part of Mariner's answer to the plug as soon as it is read, the bytes that came with the headers included (Erlang's `:httpc` held those until more came, so a streamed page's first part waited for its second), and keeps its connections between calls (its pool, `Mariner.Finch`, started by the package's application). It never sends a call again.
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), served by `sail serve --render` (or `createMarinerHandler({ render })`, the Nitro module with `render`), with `SAIL_RENDER_SECRET` set. Phoenix calls it from the server, so it can be on an internal address. `--render-origin` is the origin the browser loads the build from.
- The island runtime on the page (`mariner-island.js` from the build, [Islands](./islands)).

## Install

The package lives in the Mariner repository, in `integrations/elixir/`, and is not on Hex yet. Until it is, add it from a checkout:

```elixir
# mix.exs
defp deps do
  [
    {:mariner_fe, path: "../mariner/integrations/elixir"},
    # …
  ]
end
```

## Configuration

The environment's variables, or `config :mariner_fe` (in `config/runtime.exs`, read on each request), or the plug's options (`use Mariner.Plug, base: "/shop"`), which win over both:

```elixir
# config/runtime.exs
config :mariner_fe,
  base: "/shop",
  forward_cookies: ~w(mariner_seed mariner_release)
```

| Environment                    | `config :mariner_fe,` | Default                                                                                         |
| ------------------------------ | --------------------- | ----------------------------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `url:`                | none: nothing rendered, the islands mount in the browser                                        |
| `MARINER_RENDER_SECRET`        | `secret:`             | none (`Authorization: Bearer …` when set)                                                       |
| `MARINER_RENDER_TIMEOUT`       | `timeout:`            | `1.5` seconds                                                                                   |
| `MARINER_BASE`                 | `base:`               | none: the page base of the apps' routes                                                         |
| `MARINER_STREAM`               | `stream:`             | `:buffered`; `in-order` or `any-order` (`true`): [streamed](#streamed-pages)                    |
| `MARINER_PAGE_FORM`            | `form:`               | `:pipe`; `json`: [the JSON form](#the-json-form), buffered only                                 |
| `MARINER_PROXY`                | `proxy:`              | off (`1`, `true`, `on`, `yes`): Mariner in front for every request                              |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects:`   | off; `true`: [an island's redirect](#an-island-s-redirect) is the page's                        |
| `MARINER_RENDER_SOCKET`        | `socket:`             | none: TCP to the URL's host and port; else [a Unix socket](#over-a-unix-socket)                 |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer:`      | `128k`: [a socket connection's buffers](#over-a-unix-socket) at least that; `off`: the system's |
|                                | `forward_headers:`    | `cookie`, `mariner-release`, `accept-language`, `user-agent`                                    |
|                                | `forward_cookies:`    | nil: every cookie of the `Cookie` header                                                        |

`MARINER_RENDER_URL` is the render endpoint, `https://mariner.internal/cdn/_mariner/render`; the package calls its sibling, the page endpoint `…/_mariner/page`.

### Over a Unix socket

With Mariner on the same machine (the same VM, or one Kubernetes pod with the socket in a volume both containers mount), the calls can go over a Unix domain socket instead of TCP: start Mariner with `sail serve --render --socket /run/mariner/mariner.sock` and set the path ([Over a Unix socket](./server-rendering#over-a-unix-socket)).

```elixir
# config/runtime.exs
config :mariner_fe,
  url: "http://localhost/cdn/_mariner/render",
  socket: "/run/mariner/mariner.sock"
```

Every call, both forms and every stream mode, connects to that file (Finch's `unix_socket`) instead of the URL's host and port. The URL still gives the path and the `Host` header (its host, and its port when it is not the scheme's default). The socket carries plain HTTP, an `https` URL's too. The connections to a socket are kept between calls in a pool of their own per path, never mixed with a TCP origin's, and no proxy from the environment applies (Finch reads none). A socket file that is missing or refuses is a failure like any other: the page as it was, one warning. The app's user needs write permission on the socket file (`660` by default: `sail serve`'s group).

Each new connection to the socket gets receive and send buffers of at least 128 KiB, set before it connects. macOS gives a Unix socket 8 KiB buffers, so a large page would cross it in many small reads and cost more CPU than over TCP. A buffer the system makes larger is left alone: Linux's defaults (about 208 KiB) are never lowered. `MARINER_RENDER_SOCKET_BUFFER` (`socket_buffer:`) sets another size (`256k`, `1m`, or bytes; at least 1024), or `off` (`0`, `:off`) to keep the system's buffers. A value it cannot read is one warning and the default; a buffer the system refuses is one warning, never a failed call. The setting is read once, when the application starts its pools: the environment, then `config :mariner_fe` (the plug's options do not change it). A kept connection keeps its buffers, and TCP connections are untouched.

## The components

Import them where your templates get their helpers (`html_helpers` in `lib/my_app_web.ex`):

```elixir
defp html_helpers do
  quote do
    import Mariner.Components
    # …
  end
end
```

```heex
<.mariner_cargo app="cart" data={@cart_cargo} nonce={@csp_nonce} />

<.mariner_island name="cart" props={@cart} id="cart" loading="visible" class="wide">
  <p>Loading your cart…</p>
</.mariner_island>
<.mariner_island name="reviews" ssr={false} />
```

`<.mariner_island>` writes the island's tag with `ssr` first, then `name`, `props`, `id`, `src`, `loading`, `timeout` and the global attributes (`class`, `hidden`, `data-*`, `aria-*`, `phx-*`). The props are a map, or a struct that encodes as a JSON object, HTML-escaped in the attribute with U+2028 and U+2029 as JSON escapes ([From a Server Template](./islands#from-a-server-template)). Elixir's `JSON` encodes them; with structs deriving `Jason.Encoder`, set `config :mariner_fe, :json_library, Jason`. The slot is the fallback. `ssr={false}` writes a client-only island.

`<.mariner_cargo>` writes an app's [cargo from the backend](./server-rendering#cargo-from-the-backend) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. Mariner sends it to the app's render, and the browser's code reads the same script.

Outside HEEx (EEx, a plain Plug app), `Mariner.Html.island(name, props, options)` and `Mariner.Html.cargo(app, data, nonce: …)` return the same HTML as strings (`raw/1` them in a Phoenix template).

## LiveView

A LiveView's first render is an ordinary HTTP page, and the plug renders its islands like a controller's (streamed too). After that LiveView patches the page from the server, and an island holds an app LiveView knows nothing about. Two things keep them apart:

```elixir
def mount(_params, _session, socket) do
  {:ok, assign(socket, cart: load_cart(), ssr: not connected?(socket))}
end
```

```heex
<.mariner_island name="cart" props={@cart} id="cart" phx-update="ignore" ssr={@ssr}>
  <p>Loading your cart…</p>
</.mariner_island>
```

- **`id` and `phx-update="ignore"`.** LiveView then leaves the island's content (the app's DOM) and its attributes other than `data-*` alone when it patches: on its connected render and on every update. Without it, a patch would put the fallback back over the app and take the pinned `src` away, which starts the island again.
- **`ssr` on the first render only.** An island LiveView renders over its socket (a `push_navigate` to another LiveView, an island added after the first render) never goes through the page endpoint, so its content is its fallback, not the app's HTML. `ssr: not connected?(socket)` writes `ssr` on the HTTP render only; an island that arrives over the socket mounts over its fallback, as a client-only island.

With `phx-update="ignore"` LiveView does not pass new props to the island either. To give the app new data, change it through [Lighthouse](./lighthouse) (a beacon both sides read), or give the island a new `id`, which makes LiveView replace the element and the island mount again.

## The plug

```elixir
# lib/my_app_web/endpoint.ex
defmodule MyAppWeb.Endpoint do
  use Phoenix.Endpoint, otp_app: :my_app
  use Mariner.Plug

  plug Plug.Static, at: "/", from: :my_app # …
  plug Plug.RequestId
  plug Plug.Telemetry, event_prefix: [:phoenix, :endpoint]
  plug Plug.Parsers, parsers: [:urlencoded, :multipart, :json], pass: ["*/*"], json_decoder: Phoenix.json_library()
  plug Plug.MethodOverride
  plug Plug.Head
  plug Plug.Session, @session_options
  plug MyAppWeb.Router
end
```

`use Mariner.Plug` goes after `use Phoenix.Endpoint` (or `use Plug.Router`, `use Plug.Builder`) and wraps the module's `call/2`, so it sees every response the endpoint sends, Phoenix's error pages included. It looks at each one. A `200` HTML response (`text/html`, or no type) sent whole (`send_resp`, as a controller's `render` and a LiveView's first render are), to a request that is not `HEAD`, not compressed, not an attachment and not a file, is the page. When it holds `<mariner-island`, the plug holds it, posts it as it is to the page endpoint ([the pipe](#the-page-endpoint)) and sends what the endpoint answers, as it arrives:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`, its `Content-Length` set when Mariner sends one (a buffered page);
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own (the session's too);
- `X-Accel-Buffering: no` on a streamed page.

`Mariner.Plug.wrap(conn, options, fun)` does the same around any function of a conn, and `Mariner.Pages.pipe/5` (the page as it goes out, part by part) and `Mariner.Pages.render/5` (its bytes, the answer read whole) for a server that holds its pages another way.

**Why `use` and not `plug`.** The package's first form, `plug Mariner.Plug` (after `Plug.Static`, before `Plug.Head`), registers a `before_send` callback, and a callback must give the page back whole before Plug sends it: it cannot copy Mariner's answer to the browser as it arrives. `use Mariner.Plug` runs the endpoint with an adapter of its own in front of the server's (Bandit's, Cowboy's) while the app makes the response: a page to render is held, everything else goes to the server's adapter as it is, and once the app returned the server's adapter is back and the page goes out through it, whole or chunked. `plug Mariner.Plug` still works: it reads the answer whole (a streamed one too) before the page goes out.

### Streamed pages

With `MARINER_STREAM=in-order` (`stream: :in_order`) the page comes back streamed top to bottom, each island in its place once its app's HTML is ready (what follows a slow island waits for it), visible without JavaScript. With `MARINER_STREAM=any-order` (or `true`) each island comes with its fallback at once and the apps' HTML at the end of the body as each render finishes, which the island runtime swaps in. Both send each app's stylesheet and module early, and the plug sends each part to the browser as a chunk as it comes. A streamed page goes out `no-store, private` with `X-Accel-Buffering: no`, and the canary seed cookie is set for every visitor without one. Keep no buffering proxy in front (nginx honours `X-Accel-Buffering`). The app's page is still held whole before the call: what streams is Mariner's answer.

A streamed page's first byte leaves before any island renders: on the bench's heavy page it fell from about 30 ms to 0.7–0.9 ms, and on the light page it came 31–38% sooner, with Mariner's CPU and the page's total time unchanged. The cost is on the backend: the first part arrives on its own, so the plug reads it and sends it as a chunk apart from the rest (the Go package measured +0.13–0.16 ms of CPU per streamed light page, +40–48%, and +6–7% on the heavy page). Buffered, the default, is unchanged and costs the backend least; the streamed modes trade backend CPU for an early first byte.

What is not a page goes out as the app sent it: another status or type, `send_file` and `Plug.Static` (they send `Accept-Ranges`), a chunked response (`send_chunked`), `HEAD`, and a WebSocket upgrade. Compression by Bandit or Cowboy (`compress: true`) happens after the plug, on what it sends. A visitor gone while the page streams ends the call.

The page's URL is `Plug.Conn.request_url/1`. Behind a load balancer that terminates TLS, put `plug Plug.RewriteOn, [:x_forwarded_proto, :x_forwarded_host, :x_forwarded_port]` first in the endpoint, so the URL is the one the visitor asked for.

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`base:`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

### An island's redirect

An app may go elsewhere while it renders on the server: a loader's `redirect()`, a guard that sends a visitor without a session to `/login`. By default the page goes out with that island left to the browser, where its app navigates. With `MARINER_ISLAND_REDIRECTS=true` (`island_redirects:`) the page itself is the redirect: a `302` to where the island went, with `Cache-Control: no-store`, the page's cookies and the answer's, and no body. The first island of the page that redirected decides; a redirect to the page's own URL is none. A [streamed page](#streamed-pages) has sent its status before its islands render, so it goes out as by default. With [Mariner in front](#proxy-mode) the plug passes the setting on as the response header `Mariner-Island-Redirects: 1`, which a controller can set for its own page (`1` or `0`). For code that calls `Mariner.Pages.pipe/5` itself, the page's `status` is `302` and its headers are the redirect's; `Mariner.Pages.render/5` has no status to give, so it gives the page.

## What is forwarded

Each call sends the page's full URL and the request headers in `forward_headers`:

| Header            | Why                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `cookie`          | The canary seed (`mariner_seed`) and the override cookie (`mariner_release`) choose each app's release |
| `mariner-release` | An override by header (`sail serve --overrides`)                                                       |
| `accept-language` | What the apps' `render()` may render by (its `request` has these headers)                              |
| `user-agent`      | The same                                                                                               |

The `Cookie` header goes as the browser sent it, Phoenix's session cookie included. To send only Mariner's, set `forward_cookies: ~w(mariner_seed mariner_release)`. Never add `authorization`.

## Failures

A missing or wrong `MARINER_RENDER_URL`, a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not a page (with the JSON form: not JSON of the right shape): the page goes out with its content as it was, and one warning is logged (`Logger`). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the components' exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser (the answer's `Mariner-Island-Errors`; on a streamed page Mariner logs them).

The timeout is the deadline for the answer's first byte: connecting, sending the page and Mariner's render (a buffered page) or its first part (a streamed one). Once the answer started, it is the page: it is not bounded by the timeout (Mariner's own `--render-timeout` bounds the renders), and an answer that breaks off (Mariner gone mid-page) leaves the page cut short, one warning logged, and the response aborted: once what came went out, the plug raises `Mariner.PageEndpointError`, so the server ends the response without its end and the browser and any cache see it incomplete. With the JSON form the timeout bounds the whole answer.

Pages are read in UTF-8 (or US-ASCII) and ISO-8859-1, the charsets of the `Content-Type` Erlang reads; a page in another charset is a failure, its islands left to the browser. An ISO-8859-1 page goes to Mariner in UTF-8 and comes back in ISO-8859-1, part by part, the characters it lacks as character references.

## CSP nonce

A `Content-Security-Policy` header on the response is sent with the call, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries its nonce. Phoenix has no nonce of its own: a plug in your `:browser` pipeline makes one, assigns it (`@csp_nonce`) and sets the header (`put_secure_browser_headers/2`); the header is on the response when the page is sent. Mariner's own scripts read the nonce from the page as described in [Content Security Policy](./csp). Give `<.mariner_cargo>` the same nonce.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)).

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://phoenix.internal:4000 --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the package renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the plug makes no call, the page keeps its `ssr` islands as the template wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`), and `Mariner-Island-Redirects: 1` with `MARINER_ISLAND_REDIRECTS`, unless it has them. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint. A LiveView behind the proxy keeps its socket to Phoenix (pass `/live` through, as any path outside Mariner's root).

## In development

`sail dev` answers the page endpoint too ([The endpoint in `sail dev`](./server-rendering#the-endpoint-in-sail-dev)): point the package at it, and your pages render the apps from their sources.

```elixir
# config/dev.exs
config :mariner_fe,
  url: "http://localhost:3000/cdn/_mariner/render",
  timeout: 6 # sail dev takes up to 5 seconds, an app's first render the longest
```

In the root layout, load `sail dev`'s `importmap.js` before the island runtime ([the dev import map](./dev-server#the-dev-import-map)):

```heex
<%= if Application.get_env(:my_app, :dev_routes) do %>
  <script src="http://localhost:3000/cdn/importmap.js"></script>
  <script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
<% else %>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
<% end %>
```

In `sail dev` each island's `src` is the app's dev `navigator.js`, the answer is always `no-store`, and no secret is checked.

## The page endpoint

The package is a helper and one call; this is the call, the page endpoint's pipe ([in the Server API](/api/server#the-pipe), with the endpoint's JSON form beside it).

`POST /{rootBase}/_mariner/page`, answered where the render endpoint is (`sail serve --render`, `createMarinerHandler({ render })`, the Nitro module with `render`, `sail dev`), with its checks: `404` when off, `405`, `401` without the secret (`Authorization: Bearer …`), `413` past 8 MiB, `400` for a bad header, errors as `{ "error": "…" }`. The body is the page as the app sent it, in UTF-8; the rest goes in the call's headers:

```http
POST /cdn/_mariner/page HTTP/1.1
Content-Type: text/html; charset=utf-8
Authorization: Bearer …
Mariner-Url: https://shop.example/product/1
Mariner-Page-Cache-Control: private, max-age=60
Mariner-Page-Content-Security-Policy: script-src 'nonce-…' 'strict-dynamic'
Mariner-Page-Vary: Accept-Encoding
Mariner-Base: /shop
Mariner-Stream: in-order
Cookie: …
Accept-Language: hr
User-Agent: …

<!doctype html>…
```

`Mariner-Url` is the visitor's URL, the forwarded headers go as they are (the visitor's `User-Agent`, or an empty one: never Mint's, which it adds to a request without one), `Mariner-Page-*` are the page's own response headers the answer depends on, `Mariner-Base` the page base, `Mariner-Stream` the stream mode (none: buffered). Mariner renders every `ssr` island (not `stream`, not `data-mariner-rendered`) with the request, the base and the nonce, the page's cargo scripts as the call's cargo, and answers the page:

```http
HTTP/1.1 200 OK
Content-Type: text/html; charset=utf-8
Cache-Control: no-store, private
Vary: Accept-Encoding, Cookie
Set-Cookie: mariner_seed=…; Path=/; SameSite=Lax; HttpOnly
Mariner-Island-Errors: [{"app":"cart","id":"cart","error":"…"}]
Content-Length: …

<!doctype html>… (the islands rendered, the head part in) …
```

The package copies the body as it arrives, sets `Cache-Control`, merges `Vary`, appends each `Set-Cookie`, passes `X-Accel-Buffering`, and logs `Mariner-Island-Errors`. A buffered answer whose island redirected names where in `Mariner-Island-Redirect`, for the page's own [redirect](#an-island-s-redirect). A page with nothing to render here comes back as it was, without `Cache-Control` or `Vary`. `Mariner.PageClient.pipe/2` makes the call alone and gives the answer with its body unread (`Mariner.PipedAnswer.read/1`, part by part), for a server that builds its pages another way.

### The JSON form

The pipe is the default. The package also speaks the endpoint's JSON form: `MARINER_PAGE_FORM=json` (`form: :json`). The page goes in a JSON object and the answer is one, read whole:

```json
{
  "html": "<!doctype html>…",
  "request": { "url": "https://shop.example/product/1", "headers": { "cookie": "…", "accept-language": "hr" } },
  "headers": { "cache-control": "private, max-age=60", "content-security-policy": "…", "vary": "Accept-Encoding" },
  "base": "/shop"
}
```

`html` is the page, `request` the visitor's request (header names lower case), `headers` the page's own response headers the answer depends on, `base` the page base. Mariner renders the page as for the pipe's buffered mode and answers:

```json
{
  "html": "<!doctype html>… (the islands rendered, the head part in) …",
  "headers": { "cache-control": "no-store, private", "vary": "Cookie" },
  "cookies": ["mariner_seed=…; Path=/; SameSite=Lax; HttpOnly"],
  "islands": [{ "app": "cart", "id": "cart", "error": "…" }],
  "rendered": true
}
```

The package sends `html`, sets `cache-control`, adds `vary`'s names, appends `cookies`, and logs the `islands` with an `error`. `redirect`, when an island redirected, is where to. `rendered: false`: nothing to render here, `html` is the page as sent. `Mariner.PageClient.post/2` makes the call alone (`Mariner.PageAnswer`).

It fits better when you want each island's outcome as data (`islands`, each with its `error` or `cached`, and `rendered`), or when something in front of Mariner (a WAF, a proxy) refuses requests with an HTML body. It is buffered only: the page goes out once the whole answer came, and the timeout bounds the whole answer. With `MARINER_STREAM` asking for a streamed mode it is buffered anyway, with one warning.

## Testing your app

Leave `MARINER_RENDER_URL` unset in tests: the plug then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- The page waits for the app: a chunked response is not rendered, and the page goes to Mariner whole (what streams is the answer); [Mariner in front](./proxy) streams the site's page as it comes.
- With `plug Mariner.Plug` (the `before_send` form) or the JSON form, the answer is read whole before the page goes out.
- Islands do not nest: an island's content is its fallback or its HTML.
- A redirect while an app renders does not redirect the page unless you ask for it ([An island's redirect](#an-island-s-redirect)), and never a streamed one: the island is left to the browser.
- Only a LiveView's first render goes through the page endpoint ([LiveView](#liveview)).
- UTF-8 and ISO-8859-1 pages only; a page in another charset leaves its islands to the browser.
- The package is not on Hex yet ([Install](#install)).
