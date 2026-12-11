# Phoenix

::: warning Experimental
The Elixir package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Elixir 1.20 on OTP 29, Phoenix 1.8, LiveView 1.2 and Plug 1.20, and declares Elixir 1.18 and later.
:::

`mariner_fe` puts server-rendered Mariner islands in Phoenix pages, and in any Plug app's. HEEx function components write the islands, and a plug sends each finished page to Mariner's page endpoint in one call. The page then goes out with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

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

- Elixir 1.18 or later (the package encodes with Elixir's `JSON`); Phoenix 1.7 or 1.8 with LiveView 1.x for the components, any Plug app for the plug. The call goes through Erlang's `:httpc`: no HTTP client to add.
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

The environment's variables, or `config :mariner_fe` (in `config/runtime.exs`, read on each request), or the plug's options, which win over both:

```elixir
# config/runtime.exs
config :mariner_fe,
  base: "/shop",
  forward_cookies: ~w(mariner_seed mariner_release)
```

| Environment              | `config :mariner_fe,` | Default                                                            |
| ------------------------ | --------------------- | ------------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `url:`                | none: nothing rendered, the islands mount in the browser           |
| `MARINER_RENDER_SECRET`  | `secret:`             | none (`Authorization: Bearer …` when set)                          |
| `MARINER_RENDER_TIMEOUT` | `timeout:`            | `1.5` seconds                                                      |
| `MARINER_BASE`           | `base:`               | none: the page base of the apps' routes                            |
| `MARINER_PROXY`          | `proxy:`              | off (`1`, `true`, `on`, `yes`): Mariner in front for every request |
|                          | `forward_headers:`    | `cookie`, `mariner-release`, `accept-language`, `user-agent`       |
|                          | `forward_cookies:`    | nil: every cookie of the `Cookie` header                           |

`MARINER_RENDER_URL` is the render endpoint, `https://mariner.internal/cdn/_mariner/render`; the package calls its sibling, the page endpoint `…/_mariner/page`.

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

A LiveView's first render is an ordinary HTTP page, and the plug renders its islands like a controller's. After that LiveView patches the page from the server, and an island holds an app LiveView knows nothing about. Two things keep them apart:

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
plug Plug.Static, at: "/", from: :my_app # …

plug Mariner.Plug

plug Plug.RequestId
plug Plug.Telemetry, event_prefix: [:phoenix, :endpoint]
plug Plug.Parsers, parsers: [:urlencoded, :multipart, :json], pass: ["*/*"], json_decoder: Phoenix.json_library()
plug Plug.MethodOverride
plug Plug.Head
plug Plug.Session, @session_options
plug MyAppWeb.Router
```

Put it after `Plug.Static` (a static file never reaches it) and before `Plug.Head`, which turns `HEAD` into `GET` for what follows. It registers a `before_send` callback and looks at each response. A `200` HTML response (`text/html`, or no type) sent whole (`send_resp`, as a controller's `render` and a LiveView's first render are), to a request that is not `HEAD`, not compressed, not an attachment and not a file, is the page. When it holds `<mariner-island`, the plug posts it to the page endpoint in one call, within the timeout, and sends what the endpoint answers:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`;
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own (the session's too).

What is not a page goes out as the app wrote it: another status or type, `send_file`, and a chunked response (`send_chunked`). Compression by Bandit or Cowboy (`compress: true`) happens after the plug, on the rendered page.

The page's URL is `Plug.Conn.request_url/1`. Behind a load balancer that terminates TLS, put `plug Plug.RewriteOn, [:x_forwarded_proto, :x_forwarded_host, :x_forwarded_port]` before it, so the URL is the one the visitor asked for.

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`base:`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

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

A missing or wrong `MARINER_RENDER_URL`, a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not JSON of the right shape: the page goes out with its content as it was, and one warning is logged (`Logger`). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the components' exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser.

The timeout is `:httpc`'s: it bounds connecting, then the answer, each.

## CSP nonce

A `Content-Security-Policy` header on the response is sent with the call, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries its nonce. Phoenix has no nonce of its own: a plug in your `:browser` pipeline makes one, assigns it (`@csp_nonce`) and sets the header (`put_secure_browser_headers/2`); the header is on the response when Mariner's callback runs. Mariner's own scripts read the nonce from the page as described in [Content Security Policy](./csp). Give `<.mariner_cargo>` the same nonce.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)).

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://phoenix.internal:4000 --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the package renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the plug makes no call, the page keeps its `ssr` islands as the template wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`) unless it has one. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint. A LiveView behind the proxy keeps its socket to Phoenix (pass `/live` through, as any path outside Mariner's root).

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

The package is a helper and one call, the same in every language; this is the call.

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

The package sends `html`, sets `cache-control`, adds `vary`'s names, appends `cookies`, and logs the `islands` with an `error`. `rendered: false`: nothing to render here, `html` is the page as sent. `Mariner.PageClient.post/2` makes the call alone.

## Testing your app

Leave `MARINER_RENDER_URL` unset in tests: the plug then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- Buffered: the page waits for the call, and a chunked response is not rendered; [Mariner in front](./proxy) streams.
- Islands do not nest: an island's content is its fallback or its HTML.
- A redirect while an app renders does not redirect the page: the island is left to the browser.
- Only a LiveView's first render goes through the page endpoint ([LiveView](#liveview)).
- UTF-8 and ISO-8859-1 pages only; a page in another charset leaves its islands to the browser.
- The package is not on Hex yet ([Install](#install)).
