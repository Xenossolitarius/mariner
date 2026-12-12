# Mariner for Elixir

Mariner islands in Phoenix (and any Plug app's) pages: HEEx function components that write the island tags and an
app's cargo script, and a plug that pipes each page holding islands through Mariner's page endpoint
(`POST /{rootBase}/_mariner/page`), which renders its `ssr` islands on the server and answers with the page itself,
sent to the browser as it arrives.

Server rendering is **experimental**, and so is this package. Guide: [docs/guide/elixir.md](../../docs/guide/elixir.md).
Not on Hex: add it from a checkout (`{:mariner_fe, path: "../mariner/integrations/elixir"}`). Elixir 1.18+ (its
`JSON` module); the call goes through Finch (HTTP/1.1 on Mint, a dependency of the package), which hands each part of
Mariner's answer on as soon as it is read (Erlang's `:httpc` held the bytes that came with the headers until more
came) and keeps its connections between calls. Plug for the plug, Phoenix LiveView 1.x for the components (both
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
# lib/my_app_web/endpoint.ex
defmodule MyAppWeb.Endpoint do
  use Phoenix.Endpoint, otp_app: :my_app
  use Mariner.Plug
  # … the endpoint's plugs as they were
end
```

`use Mariner.Plug` (after `use Phoenix.Endpoint`, `use Plug.Router` or `use Plug.Builder`) wraps the module's `call/2`:
the app runs with an adapter of the plug's in front of the server's, which holds a `200` HTML response sent whole
(`send_resp`, as a controller's `render` and a LiveView's first render are) to a request that is not `HEAD`, holding
`<mariner-island`, and not compressed, an attachment or a file. Everything else (chunked, `send_file`, another status
or type, `HEAD`, an upgrade) goes to the server as it is. The held page goes to the page endpoint as it is (the pipe:
the page as the body, the request's URL, forwarded headers, the page's `Cache-Control`, `Content-Security-Policy` and
`Vary` and the page base as headers), and the answer goes to the browser as it arrives: whole with its
`Content-Length` (buffered), or chunked part by part (`MARINER_STREAM`: `in-order`, `any-order`), with its
`Cache-Control`, its `Vary` names added to the page's, its cookies after the page's own and its `X-Accel-Buffering`.
The timeout is the deadline for the answer's first byte. Any failure before it (no URL, the network, the timeout, a
status other than `200`, an answer that is not a page) sends the page as it was, every `<mariner-island ssr ` made
`<mariner-island `, so those islands mount in the browser, and logs one warning (`Logger`); an answer that breaks off
after it ends the response incomplete (`Mariner.PageEndpointError`, one warning). With `MARINER_ISLAND_REDIRECTS=1`
(`island_redirects: true`) a buffered page whose island's app redirected while it rendered is a `302` to where it went
instead: no body, `Cache-Control: no-store`, the page's other headers and cookies and the answer's cookies. With Mariner
in front (`sail serve --proxy`: the request's `Mariner-Proxy` header, or `MARINER_PROXY`) it calls nothing and adds
`Mariner-Base` when one is configured (and `Mariner-Island-Redirects: 1` with `island_redirects`).

A `before_send` callback cannot stream (it must give the page back whole before it is sent): that is why the plug wraps
`call/2`. The first form, `plug Mariner.Plug` (after `Plug.Static`, before `Plug.Head`), still works, the answer read
whole.

### Two forms

The page endpoint has two forms; the pipe is the default. `MARINER_PAGE_FORM=json` (`form: :json`) takes the JSON form
instead: the page and its metadata in a JSON object, the answer one (`html`, `headers`, `cookies`, and each island's
outcome in `islands` with its `error` or `cached`, `rendered`), read whole. It fits when you want those outcomes as
data, or when a WAF or proxy in front of Mariner refuses requests with an HTML body. It is buffered only: with a
streamed `MARINER_STREAM` it is buffered anyway, with one warning.

## Configuration

| Environment                    | `config :mariner_fe,` | Default                                                                  |
| ------------------------------ | --------------------- | ------------------------------------------------------------------------ |
| `MARINER_RENDER_URL`           | `url:`                | none: nothing rendered, the islands mount in the browser                 |
| `MARINER_RENDER_SOCKET`        | `socket:`             | none: TCP to the URL's host and port                                     |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer:`      | `128k`: a socket connection's buffers at least that; `off`: the system's |
| `MARINER_RENDER_SECRET`        | `secret:`             | none (`Authorization: Bearer …` when set)                                |
| `MARINER_RENDER_TIMEOUT`       | `timeout:`            | `1.5` seconds: the deadline for the answer's first byte                  |
| `MARINER_BASE`                 | `base:`               | none: the page base of the apps' routes                                  |
| `MARINER_STREAM`               | `stream:`             | `:buffered`; `in-order`, `any-order` (`true`): streamed                  |
| `MARINER_PAGE_FORM`            | `form:`               | `:pipe`; `json`: the JSON form, buffered only                            |
| `MARINER_PROXY`                | `proxy:`              | off: Mariner in front for every request                                  |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects:`   | off: an island's redirect left to its app in the browser                 |
|                                | `forward_headers:`    | `cookie`, `mariner-release`, `accept-language`, `user-agent`             |
|                                | `forward_cookies:`    | nil: every cookie of the `Cookie` header                                 |

Read on each request: the environment, then `config :mariner_fe` (`config/runtime.exs`), then the plug's options
(`use Mariner.Plug, base: "/shop"`); `socket_buffer` once, when the application starts its pools (the environment,
then `config :mariner_fe`). `MARINER_RENDER_URL` is the render endpoint
(`http://localhost:3000/mariner/_mariner/render`); the page endpoint is its sibling, `…/_mariner/page`.

### Over a Unix domain socket

With Mariner and your app on one host (or in one Kubernetes pod, the socket in a shared `emptyDir`),
`sail serve --render --socket /run/mariner/mariner.sock` listens on a socket file, and `MARINER_RENDER_SOCKET`
(`socket:`) is its path: every call (both forms, every stream mode) connects there instead of the URL's host and port.
`MARINER_RENDER_URL` stays a URL (`http://localhost/mariner/_mariner/render`) for the path and the `Host` header (its
host, and its port when it has one other than the scheme's default). The socket carries plain HTTP: with an `https` URL
the call is plain HTTP over the socket too. The connections to a socket are kept between calls in a pool of their own
per path, never mixed with a TCP origin's, and no proxy from the environment (`HTTP_PROXY`, `ALL_PROXY`, …) applies:
Finch reads none. A socket file that is missing or refuses is a failure like any other: the page as it was, one
warning. The user your app runs as needs to be able to write to the socket (`sail serve`'s `--socket-mode`, 660 by
default: its group).

Each new connection to the socket gets receive and send buffers of at least 128 KiB (`recbuf`, `sndbuf`), set before it
connects: macOS gives a Unix socket 8 KiB, so a large page would cross it in many small reads. A buffer the system
makes larger is left alone (Linux's, about 208 KiB, are never lowered). `MARINER_RENDER_SOCKET_BUFFER`
(`socket_buffer:`) sets another size (`256k`, `1m`, or bytes; at least 1024), or `off` (`0`) to keep the system's; a
value it cannot read is one warning and the default, a buffer the system refuses one warning, never a failed call. A
kept connection keeps its buffers; TCP connections are untouched.

## Tests

```bash
mix deps.get
mix test
```

The unit tests run against `integrations/fixtures/page-endpoint.mjs` (Node; skipped without it).
`test/integration_test.exs` runs against a real endpoint when `MARINER_RENDER_URL` is set, over a socket when
`MARINER_RENDER_SOCKET` is set too (`MARINER_TEST_APP`, default `tides`): the JSON form, then the pipe buffered, in
order and in any order.
