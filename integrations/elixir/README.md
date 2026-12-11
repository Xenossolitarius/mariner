# Mariner for Elixir

Mariner islands in Phoenix (and any Plug app's) pages: HEEx function components that write the island tags and an
app's cargo script, and a plug that sends each page holding islands to Mariner's page endpoint
(`POST /{rootBase}/_mariner/page`), which renders its `ssr` islands on the server.

Server rendering is **experimental**, and so is this package. Guide: [docs/guide/elixir.md](../../docs/guide/elixir.md).
Not on Hex: add it from a checkout (`{:mariner_fe, path: "../mariner/integrations/elixir"}`). Elixir 1.18+ (its
`JSON` module), Erlang's `:httpc` for the call; Plug for the plug, Phoenix LiveView 1.x for the components (both
optional dependencies: your app has them).

## Templates

```heex
<.mariner_cargo app="cart" data={@cart_cargo} nonce={@csp_nonce} />

<.mariner_island name="cart" props={@cart} id="cart" loading="visible">
  <p>Loading…</p>
</.mariner_island>
```

`import Mariner.Components` (in your web module's `html_helpers`). `<.mariner_island>` writes
`<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart"><p>Loading…</p></mariner-island>`: `ssr`
first (`ssr={false}` for a client-only island), the props (a map, or a struct that encodes as a JSON object) in the
attribute, HTML-escaped (U+2028 and U+2029 as JSON escapes), `id`, `src`, `loading`, `timeout`, then the global
attributes (`class`, `hidden`, `data-*`, `phx-update`), the slot as the fallback. `<.mariner_cargo>` writes the app's
cargo for this page view as `<script type="application/json" data-mariner="cargo" data-app="cart">`, `<` as a JSON
escape. In a LiveView: `id`, `phx-update="ignore"` and `ssr={@ssr}` with `ssr: not connected?(socket)` (the guide).
Outside HEEx: `Mariner.Html.island/3` and `Mariner.Html.cargo/3` return strings.

## The plug

```elixir
# lib/my_app_web/endpoint.ex, after Plug.Static and before Plug.Head
plug Mariner.Plug
```

It registers a `before_send` callback. On a `200` HTML response sent whole (`send_resp`, as a controller's `render`
and a LiveView's first render are), not chunked (`send_chunked`), not a file (`send_file`, `Accept-Ranges`), not
`HEAD`, and holding `<mariner-island`, it posts the page (with the request's URL and forwarded headers, the page's
`Cache-Control`, `Content-Security-Policy` and `Vary`, the page base) to the page endpoint within the timeout, and
sends the answer: its HTML, its `Cache-Control`, its `Vary` names added to the page's, its cookies after the page's
own. Any failure (no URL, the network, the timeout, a status other than `200`, an answer that is not one) sends the
page as it was, every `<mariner-island ssr ` made `<mariner-island `, so those islands mount in the browser, and logs
one warning (`Logger`). With Mariner in front (`sail serve --proxy`: the request's `Mariner-Proxy` header, or
`MARINER_PROXY`) it calls nothing and adds `Mariner-Base` when one is configured.

## Configuration

| Environment              | `config :mariner_fe,` | Default                                                      |
| ------------------------ | --------------------- | ------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `url:`                | none: nothing rendered, the islands mount in the browser     |
| `MARINER_RENDER_SECRET`  | `secret:`             | none (`Authorization: Bearer …` when set)                    |
| `MARINER_RENDER_TIMEOUT` | `timeout:`            | `1.5` seconds                                                |
| `MARINER_BASE`           | `base:`               | none: the page base of the apps' routes                      |
| `MARINER_PROXY`          | `proxy:`              | off: Mariner in front for every request                      |
|                          | `forward_headers:`    | `cookie`, `mariner-release`, `accept-language`, `user-agent` |
|                          | `forward_cookies:`    | nil: every cookie of the `Cookie` header                     |

Read on each request: the environment, then `config :mariner_fe` (`config/runtime.exs`), then the plug's options
(`plug Mariner.Plug, base: "/shop"`). `MARINER_RENDER_URL` is the render endpoint
(`http://localhost:3000/mariner/_mariner/render`); the page endpoint is its sibling, `…/_mariner/page`.

## Tests

```bash
mix deps.get
mix test
```

The unit tests run against `integrations/fixtures/page-endpoint.mjs` (Node; skipped without it).
`test/integration_test.exs` runs against a real endpoint when `MARINER_RENDER_URL` is set (`MARINER_TEST_APP`, default
`tides`).
