# Phoenix

::: warning Experimental
The Elixir package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Elixir 1.20 on OTP 29, Phoenix 1.8, LiveView 1.2 and Plug 1.20, and declares Elixir 1.18 and later.
:::

`mariner_fe` puts server-rendered apps in Phoenix pages, and in any Plug app's. HEEx components write the island tags, and a plug sends each finished page to Mariner and passes its answer on to the browser.

This page has what is particular to Phoenix. [From Your Backend](./backends) has what every language shares: how it works, what each setting does, streamed pages, and what happens when something fails.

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

## What you need

- Elixir 1.18 or later.
- Phoenix 1.7 or 1.8 with LiveView 1.x for the components. Any Plug app works with the plug alone.
- Apps built for the server, a Mariner server and the island runtime ([What You Need](./backends#what-you-need)).

The package brings [Finch](https://hex.pm/packages/finch) for its calls, with a connection pool of its own (`Mariner.Finch`).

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

Set the environment variables, or `config :mariner_fe` in `config/runtime.exs`, or the plug's options (`use Mariner.Plug, base: "/shop"`). The plug's options win over both, and the config over the environment:

```elixir
# config/runtime.exs
config :mariner_fe,
  base: "/shop",
  forward_cookies: ~w(mariner_seed mariner_release)
```

What each setting does, and its default, is on [From Your Backend](./backends#settings).

| Environment                    | `config :mariner_fe,`                                                             |
| ------------------------------ | --------------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `url:`                                                                            |
| `MARINER_RENDER_SECRET`        | `secret:`                                                                         |
| `MARINER_RENDER_TIMEOUT`       | `timeout:`, in seconds                                                            |
| `MARINER_STREAM`               | `stream:`: `:in_order` or `:any_order`                                            |
| `MARINER_BASE`                 | `base:`                                                                           |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects:`                                                               |
| `MARINER_PROXY`                | `proxy:`                                                                          |
| `MARINER_PAGE_FORM`            | `form:`: `:pipe` or `:json`                                                       |
| `MARINER_RENDER_SOCKET`        | `socket:`                                                                         |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer:` (read once, when the application starts; not a plug option)      |
| none                           | `forward_headers:`: the headers to [forward](./backends#what-is-forwarded)        |
| none                           | `forward_cookies:`: the cookies to forward, all of them when `nil`                |
| none                           | `json_library:`: `Jason`, when your props are structs that derive `Jason.Encoder` |

### Over a Unix socket

Set `MARINER_RENDER_SOCKET`, or `socket:` ([what it does](./backends#over-a-unix-socket)). Its connections have a pool of their own.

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

`<.mariner_cargo>` writes an app's [cargo from the backend](./ssr-cargo) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. Mariner sends it to the app's render, and the browser's code reads the same script.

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
  # … the plugs you have
  plug MyAppWeb.Router
end
```

`use Mariner.Plug` goes after `use Phoenix.Endpoint` (or `use Plug.Router`, `use Plug.Builder`). It sees every response the endpoint sends, Phoenix's error pages included. [Which pages it renders](./backends#how-it-works) and what it changes on the response is the same for every backend. These go out as the app sent them:

- `send_file` and `Plug.Static` (they send `Accept-Ranges`)
- a chunked response (`send_chunked`)
- a WebSocket upgrade

Compression by Bandit or Cowboy (`compress: true`) happens after the plug, so you can leave it on. When the visitor leaves while a page streams, the call to Mariner ends.

**Why `use` and not `plug`.** `plug Mariner.Plug` (after `Plug.Static`, before `Plug.Head`) works too, but it is the older way and cannot stream: it registers a `before_send` callback, which must give Plug the whole page back. `use Mariner.Plug` wraps the endpoint instead, so Mariner's answer can go out as it arrives.

### Streamed pages

Set `MARINER_STREAM`, or `stream: :in_order` ([the two orders and what they cost](./backends#streamed-pages)). The plug sends each part to the browser as a chunk. A LiveView's first render streams too.

## Good to know

- **The page's URL** is `Plug.Conn.request_url/1`. Behind a load balancer that ends TLS, put `plug Plug.RewriteOn, [:x_forwarded_proto, :x_forwarded_host, :x_forwarded_port]` first in the endpoint.
- **CSP:** Phoenix has no nonce of its own. A plug in your `:browser` pipeline makes one, assigns it (`@csp_nonce`) and sets the header (`put_secure_browser_headers/2`). Give `<.mariner_cargo>` the same nonce.
- **Warnings** go to `Logger`.
- **When Mariner stops halfway**, the plug raises `Mariner.PageEndpointError` once what came went out, and the server ends the response there.
- **Character sets:** UTF-8 and ISO-8859-1. A page in another one is left to the browser.
- **Behind Mariner's proxy**, a LiveView keeps its socket to Phoenix: `/live` passes through like any other path.

## Calling Mariner yourself

For a server that makes its pages another way, without `use Mariner.Plug`:

| Call                                    | What you get                                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `Mariner.Plug.wrap(conn, options, fun)` | The same as the plug, around any function of a conn                                                                       |
| `Mariner.Pages.pipe/5`                  | The page as it goes out, part by part. Its `status` is `302` when [an island redirected](./backends#an-island-s-redirect) |
| `Mariner.Pages.render/5`                | The page's bytes, read whole                                                                                              |
| `Mariner.PageClient.pipe/2`             | Mariner's answer alone, to read part by part with `Mariner.PipedAnswer.read/1`                                            |
| `Mariner.PageClient.post/2`             | The [JSON form](./backends#the-json-form)'s answer, as a `Mariner.PageAnswer`                                             |

## In development

```elixir
# config/dev.exs
config :mariner_fe,
  url: "http://localhost:3000/cdn/_mariner/render",
  timeout: 6 # sail dev takes up to 5 seconds, an app's first render the longest
```

Your pages then render the apps from their source. In the root layout, load `sail dev`'s scripts while you develop ([why](./backends#while-you-develop)):

```heex
<%= if Application.get_env(:my_app, :dev_routes) do %>
  <script src="http://localhost:3000/cdn/importmap.js"></script>
  <script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
<% else %>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
<% end %>
```

## Limits

- Only a LiveView's first render is rendered by Mariner ([LiveView](#liveview)).
- UTF-8 and ISO-8859-1 pages only.
- The package is not on Hex yet ([Install](#install)).
- What every backend shares: [Limits](./backends#limits).
