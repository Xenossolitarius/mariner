# Mariner for Rust

Mariner islands in Axum (and any tower) pages: helpers that write the island tags and an app's cargo script (for
minijinja and askama too), and a tower layer that pipes each page holding islands through Mariner's page endpoint
(`POST /{rootBase}/_mariner/page`, the page as it is, or in its JSON form), which renders its `ssr` islands on the
server, and copies the answer to the browser as it arrives.

Server rendering is **experimental**, and so is this crate. Guide: [docs/guide/rust.md](../../docs/guide/rust.md).
Crate `mariner-fe` (library `mariner`), not on crates.io: add it from the repository or a checkout. Rust 1.88+
(edition 2024), Tokio; the call goes through hyper's client over HTTP/1.1 (`http://` only), over TCP or a Unix domain
socket.

```toml
[dependencies]
mariner-fe = { git = "https://github.com/Xenossolitarius/mariner", features = ["minijinja"] }
```

## Templates

```rust
let options = mariner::IslandOptions { id: Some("cart".into()), fallback: "<p>Loading…</p>".into(), ..Default::default() };
let island = mariner::island("cart", &cart, &options)?; // <mariner-island ssr name="cart" props="…" id="cart">…
let script = mariner::cargo("cart", &cart_cargo, Some(&nonce))?;
```

`island(name, props, options)` writes `ssr` first (`client_only: true` for a client-only island), the props (anything
`Serialize` that is a JSON object; `&()` for none) in the attribute, HTML-escaped (U+2028 and U+2029 as JSON escapes),
`id`, `src`, `loading`, `timeout`, then `attributes`, the fallback as given. `cargo(app, data, nonce)` writes the app's
cargo for this page view as `<script type="application/json" data-mariner="cargo" data-app="cart">`, `<` as a JSON
escape.

With the `minijinja` feature, `mariner::minijinja::add_to_environment(&mut env)` adds `mariner_island`,
`mariner_island_start` and `mariner_cargo`:

```jinja
{{ mariner_cargo("cart", cart_cargo, nonce) }}
{{ mariner_island("cart", cart, id="cart", fallback="Loading…", class="wide") }}
```

With the `askama` feature, `mariner::askama::{island, island_with, island_start, island_start_with, cargo}` return
safe output:

```jinja
{{ mariner::askama::island_with("cart", cart, cart_options)? }}
```

## The layer

```rust
let app = Router::new().route("/", get(home)).layer(mariner::MarinerLayer::from_env());
```

On a `200` HTML response whose body is whole (its size known, as `Html<String>`'s is), not streamed
(`Body::from_stream`, SSE), not a file (`ServeDir`, `Accept-Ranges`), not `HEAD`, up to 8 MiB, and holding
`<mariner-island`, it pipes the page through the page endpoint: the page's bytes as the call's body, the request's URL
(`Mariner-Url`), the forwarded headers as they are, the page's `Cache-Control`, `Content-Security-Policy` and `Vary`
(`Mariner-Page-*`), the page base (`Mariner-Base`) and the stream mode (`Mariner-Stream`) as headers, and the
response's body is the answer, the page itself, each part going out as it arrives: its `Cache-Control`, its `Vary`
names added to the page's, its cookies after the page's own, `X-Accel-Buffering`, its `Content-Length` when buffered;
streamed (`MARINER_STREAM`: `in-order`, `any-order`) chunked. Any failure before the answer's first byte (no URL, the
network, the timeout, a status other than `200`, an answer that is not a page) sends the page as it was, every
`<mariner-island ssr ` made `<mariner-island `, so those islands mount in the browser, and logs one warning
(`tracing::warn!`). After it the answer is the page: one that breaks off ends the body with an error (one warning), so
the server aborts the response, the page cut short. With `MARINER_ISLAND_REDIRECTS=1` (`config.island_redirects =
true`) a buffered page whose island's app redirected while it rendered is a `302` to where it went instead: no body,
`Cache-Control: no-store`, the page's other headers and cookies and the answer's cookies. `Pages::pipe` does the same
for a server of your own (its `status()` is the response's), `Pages::render` reads the page whole. With Mariner in front
(`sail serve --proxy`: the request's `Mariner-Proxy` header, or `MARINER_PROXY`) it calls nothing and adds
`Mariner-Base` when one is configured (and `Mariner-Island-Redirects: 1` with `island_redirects`).

The page endpoint has two forms; the pipe is the default. `MARINER_PAGE_FORM=json` (`config.form =
mariner::PageForm::Json`) takes the JSON form (`docs/api/server/endpoints.md`, "The page endpoint"): the page in a JSON object
(`html`, `request`, `headers`, `base`), the answer one, read whole within the timeout (`html`, `headers`, `cookies`,
`islands`, `rendered`), its page sent whole with its `Content-Length`, the islands with an `error` one warning;
`PageClient::post` makes the call alone. It suits a backend that wants each island's outcome as data, or calls that
pass an intermediary (a WAF, a proxy) refusing HTML request bodies. It is buffered only: a streamed `MARINER_STREAM`
is ignored, with one warning.

## Configuration

| Environment                    | `mariner::Config`  | Default                                                               |
| ------------------------------ | ------------------ | --------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `url`              | none: nothing rendered, the islands mount in the browser              |
| `MARINER_RENDER_SOCKET`        | `socket`           | none: TCP to the URL's host and port                                  |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer`    | 128 KiB: a socket connection's buffers at least that; `off`: the OS's |
| `MARINER_RENDER_SECRET`        | `secret`           | none (`Authorization: Bearer …` when set)                             |
| `MARINER_RENDER_TIMEOUT`       | `timeout`          | `1.5` seconds                                                         |
| `MARINER_BASE`                 | `base`             | none: the page base of the apps' routes                               |
| `MARINER_STREAM`               | `stream`           | buffered; `in-order`, or `any-order` (`true`): streamed               |
| `MARINER_PAGE_FORM`            | `form`             | `pipe`; `json`: the JSON form, buffered only                          |
| `MARINER_PROXY`                | `proxy`            | off: Mariner in front for every request                               |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects` | off: an island's redirect left to its app in the browser              |
|                                | `forward_headers`  | `cookie`, `mariner-release`, `accept-language`, `user-agent`          |
|                                | `forward_cookies`  | `None`: every cookie of the `Cookie` header                           |

`Config::from_env()` reads the environment; change the fields after it and give it to `MarinerLayer::new`. The timeout
is the deadline for the answer's first byte (the JSON form's: for the whole answer). A `MARINER_PAGE_FORM` that is
neither `pipe` nor `json` is the pipe, with one warning. `MARINER_RENDER_URL` is the render endpoint
(`http://localhost:3000/mariner/_mariner/render`); the page endpoint is its sibling, `…/_mariner/page`.

With Mariner on the same host (a VM, or one Kubernetes pod with the socket in a shared `emptyDir`),
`MARINER_RENDER_SOCKET` (`config.socket = Some(path.into())`) makes every call connect to that Unix domain socket
(`sail serve --render --socket <path>`) instead of the URL's host and port, in both forms and every stream mode. The
URL keeps its host and path (`http://localhost/mariner/_mariner/render`): its host (and port) is the `Host` header.
It stays `http://`: the socket carries plain HTTP, and an `https://` URL is a failure, as without a socket. The kept
connections go to the socket, in a pool of their own. No proxy from the environment (`HTTP_PROXY`, `HTTPS_PROXY`,
`ALL_PROXY`) applies, to a socket or a TCP call: the client reads none. A socket that is not there or refuses is a
failed call (the page as it was, its islands in the browser, one warning). Unix only: elsewhere a socket set makes
every call fail that way.

Each new socket connection's receive and send buffers (`SO_RCVBUF`, `SO_SNDBUF`) are raised to 128 KiB before it
connects, where the OS gives less (macOS: 8 KiB, so a large page would cross the socket in many small reads); a larger
one stays (Linux's, about 208 KiB). `MARINER_RENDER_SOCKET_BUFFER` (`config.socket_buffer`, a `mariner::SocketBuffer`)
takes another size (`256k`, `1m`, or bytes, at least 1024) or `off` (`0`): the OS's; anything else is the default,
with one warning. A failure to read or set them is no failed call (one warning per process). TCP connections are never
touched.

## Tests

```bash
cargo test -j 2 --all-features
```

The tests run against `integrations/fixtures/page-endpoint.mjs` (Node; each returns at once without it).
`tests/integration.rs` runs against a real endpoint when `MARINER_RENDER_URL` is set (`MARINER_TEST_APP`, default
`tides`): the pipe buffered, in order and in any order, then the JSON form; over a socket with `MARINER_RENDER_SOCKET`.
