# Axum

::: warning Experimental
The Rust crate is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Rust 1.100, Axum 0.8, minijinja 3.1 and askama 0.16, and declares Rust 1.88 and later.
:::

`mariner-fe` puts server-rendered Mariner islands in Axum pages, and in any tower service's. Helpers write the islands (in minijinja and askama templates too), and a tower layer pipes each finished page through Mariner's page endpoint: one call that sends the page as it is and copies Mariner's answer to the browser as it arrives (or, with [the JSON form](#the-json-form), sends it in a JSON object and reads the answer whole). The page then goes out with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

```jinja
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  {{ mariner_island("catalog", {"category": category}, id="catalog-1", fallback="Loading…") }}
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

- Rust 1.88 or later and Tokio. The layer is tower's (`tower::Layer` over `http` types), so it fits Axum 0.8 and any tower-based server. The call goes through hyper's client over HTTP/1.1.
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), served by `sail serve --render` (or `createMarinerHandler({ render })`, the Nitro module with `render`), with `SAIL_RENDER_SECRET` set, on an `http://` address: the crate calls over plain HTTP, so the render service sits on an internal address (or TLS ends in front of it). `--render-origin` is the origin the browser loads the build from.
- The island runtime on the page (`mariner-island.js` from the build, [Islands](./islands)).

## Install

The crate lives in the Mariner repository, in `integrations/rust/`, and is not on crates.io yet. Until it is, take it from the repository (or a checkout with `path`):

```toml
# Cargo.toml
[dependencies]
mariner-fe = { git = "https://github.com/Xenossolitarius/mariner", features = ["minijinja"] }
```

The library is `mariner`. The features: `minijinja` (its functions) and `askama` (its helpers); the layer and the plain helpers need none.

## Configuration

`Config::from_env()` reads the environment's variables; change its fields after it:

```rust
let mut config = mariner::Config::from_env();
config.base = "/shop".into();
config.forward_cookies = Some(vec!["mariner_seed".into(), "mariner_release".into()]);
```

| Environment                    | `mariner::Config`  | Default                                                                                      |
| ------------------------------ | ------------------ | -------------------------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `url`              | none: nothing rendered, the islands mount in the browser                                     |
| `MARINER_RENDER_SECRET`        | `secret`           | none (`Authorization: Bearer …` when set)                                                    |
| `MARINER_RENDER_TIMEOUT`       | `timeout`          | `1.5` seconds                                                                                |
| `MARINER_BASE`                 | `base`             | none: the page base of the apps' routes                                                      |
| `MARINER_STREAM`               | `stream`           | buffered; `in-order` or `any-order` (`true`): [streamed](#streamed-pages)                    |
| `MARINER_PAGE_FORM`            | `form`             | `pipe`; `json`: [the JSON form](#the-json-form), buffered only                               |
| `MARINER_PROXY`                | `proxy`            | off (`1`, `true`, `on`, `yes`): Mariner in front for every request                           |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects` | off; `true`: [an island's redirect](#an-island-s-redirect) is the page's                     |
| `MARINER_RENDER_SOCKET`        | `socket`           | none: TCP to the URL's host and port; else [a Unix socket](#over-a-unix-socket)              |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer`    | 128 KiB: [a socket connection's buffers](#over-a-unix-socket) at least that; `off`: the OS's |
|                                | `forward_headers`  | `cookie`, `mariner-release`, `accept-language`, `user-agent`                                 |
|                                | `forward_cookies`  | `None`: every cookie of the `Cookie` header                                                  |

`MARINER_RENDER_URL` is the render endpoint, `http://mariner.internal:3000/cdn/_mariner/render`; the crate calls its sibling, the page endpoint `…/_mariner/page`. `MARINER_PAGE_FORM` (`config.form = mariner::PageForm::Json`) chooses the endpoint's form: the pipe (the default) or [the JSON form](#the-json-form); a value that is neither is the pipe, with one warning.

### Over a Unix socket

With Mariner on the same machine (the same VM, or one Kubernetes pod with the socket in a volume both containers mount), the calls can go over a Unix domain socket instead of TCP: start Mariner with `sail serve --render --socket /run/mariner/mariner.sock` and set the path ([Over a Unix socket](./server-rendering#over-a-unix-socket)).

```rust
let mut config = mariner::Config::from_env();
config.socket = Some("/run/mariner/mariner.sock".into()); // or MARINER_RENDER_SOCKET
```

Every call, in both forms and every stream mode, connects to that file instead of the URL's host and port. The URL keeps its host and path (`http://localhost/cdn/_mariner/render`): its host is the `Host` header. It stays `http://`: the socket carries plain HTTP, and an `https://` URL is a failure, as without a socket (the crate has no TLS). The kept connections go to the socket, in a pool of their own. No proxy from the environment applies, to a socket call or a TCP one: the client reads none. A socket that is not there or that refuses is a failed call (the page as it was, its islands in the browser, one warning). Unix only: elsewhere a socket set makes every call fail that way.

Each new connection to the socket gets receive and send buffers (`SO_RCVBUF`, `SO_SNDBUF`) of at least 128 KiB, set before it connects. macOS gives a Unix socket 8 KiB buffers, so a large page would cross it in many small reads. A buffer the OS makes larger stays as it is: Linux's, about 208 KiB, are never lowered. `MARINER_RENDER_SOCKET_BUFFER` (`config.socket_buffer = mariner::SocketBuffer::Size(256 << 10)`) takes another size (`256k`, `1m`, or bytes, at least 1024), or `off` (`0`) to keep the OS's; anything else is the default, with one warning. A kept connection keeps its buffers, and TCP connections are never touched.

## The helpers

```rust
use mariner::{IslandOptions, cargo, island};

let options = IslandOptions {
    id: Some("cart".into()),
    loading: Some("visible".into()),
    fallback: "<p>Loading your cart…</p>".into(),
    attributes: vec![("class".into(), "wide".into())],
    ..Default::default()
};
let cart_island = island("cart", &cart, &options)?;
let cart_cargo = cargo("cart", &cart_data, Some(&nonce))?;
```

`island(name, props, options)` writes the island's tag with `ssr` first, then `name`, `props`, `id`, `src`, `loading`, `timeout` and `attributes` in order (`true` or `""` writes the name alone, `false` nothing). The props are anything `Serialize` that serializes to a JSON object (`&()` or `None` for none), HTML-escaped in the attribute with U+2028 and U+2029 as JSON escapes ([From a Server Template](./islands#from-a-server-template)). `fallback` is HTML written as it is. `client_only: true` writes a client-only island. `island_start` writes the start tag only: the template writes the fallback and `</mariner-island>`.

`cargo(app, data, nonce)` writes an app's [cargo from the backend](./server-rendering#cargo-from-the-backend) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. Mariner sends it to the app's render, and the browser's code reads the same script.

### minijinja

```rust
let mut env = minijinja::Environment::new();
mariner::minijinja::add_to_environment(&mut env);
```

```jinja
{{ mariner_cargo("cart", cart_cargo, nonce) }}

{{ mariner_island("cart", cart, id="cart", loading="visible", class="wide", fallback="Loading your cart…") }}
{{ mariner_island_start("cart", cart, attributes={"data-track": "cart"}) }}<p>Loading your cart…</p></mariner-island>
{{ mariner_island("reviews", none, ssr=false) }}
```

The keyword arguments are the options; `fallback` is escaped unless it is safe (`|safe`, markup), `ssr=false` writes a client-only island, `attributes` takes a map (for names like `data-track`), and any other keyword is an extra attribute. The functions return safe strings, written as they are.

### askama

```rust
#[derive(askama::Template)]
#[template(path = "cart.html")]
struct CartPage {
    cart: Cart,
    cart_options: mariner::IslandOptions,
    cart_cargo: CartCargo,
    nonce: String,
}
```

```jinja
{{ mariner::askama::cargo("cart", cart_cargo, Some(nonce.as_str()))? }}

{{ mariner::askama::island_with("cart", cart, cart_options)? }}
{{ mariner::askama::island_start("cart", cart)? }}<p>Loading your cart…</p></mariner-island>
```

`island`, `island_with`, `island_start`, `island_start_with` and `cargo` return `askama::filters::Safe`, so askama writes them as they are; `?` turns a helper's error (props that are not a JSON object) into the template's.

## The layer

```rust
use axum::{Router, routing::get};

let app = Router::new()
    .route("/product/{id}", get(product))
    .layer(mariner::MarinerLayer::from_env());
```

Add it inside any compression layer (tower-http's `CompressionLayer` goes after it in `.layer()` calls, so it wraps Mariner's). The layer looks at each response. A `200` HTML response (`text/html`, or no type) to a request that is not `HEAD`, not compressed, not an attachment and not a file, whose body is whole (its size known: `Html<String>`, a template rendered to a `String`), up to 8 MiB, is the page. When it holds `<mariner-island`, the layer posts it as it is to the page endpoint ([the pipe](#the-page-endpoint)) and sends what the endpoint answers, as it arrives:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`, its `Content-Length` set when Mariner sends one (a buffered page);
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own;
- `X-Accel-Buffering: no` on a streamed page.

The response's body is Mariner's answer itself, each part handed to the server as it comes (`mariner::PipedPage`): the layer reads no answer whole, a buffered one goes out as it arrives too, with its `Content-Length`. With `MARINER_PAGE_FORM=json` the layer posts the page in [the JSON form](#the-json-form) instead and sends the answer's page whole, with its `Content-Length`. `mariner::Pages::pipe(body, &mut headers, url, &request)` does the same for a server that holds its pages another way, and `Pages::render` gives the page's bytes (the answer read whole).

### Streamed pages

With `MARINER_STREAM=in-order` (`config.stream = mariner::StreamMode::InOrder`) the page comes back streamed top to bottom, each island in its place once its app's HTML is ready (what follows a slow island waits for it), visible without JavaScript. With `MARINER_STREAM=any-order` (or `true`) each island comes with its fallback at once and the apps' HTML at the end of the body as each render finishes, which the island runtime swaps in. Both send each app's stylesheet and module early, and hyper writes each part to the browser as it comes, chunked. A streamed page goes out `no-store, private` with `X-Accel-Buffering: no`, and the canary seed cookie is set for every visitor without one. Keep compression outside the layer and no buffering proxy in front (nginx honours `X-Accel-Buffering`). The handler's page is still whole before the call: what streams is Mariner's answer. [The JSON form](#the-json-form) is buffered only: with `MARINER_PAGE_FORM=json` a streamed `MARINER_STREAM` is ignored, with one warning.

What a streamed mode costs: its first byte leaves before any island renders. On the bench's heavy page it fell from about 30 ms to 0.7–0.9 ms, and on the light page it came 31–38% sooner, with Mariner's CPU and the page's total time unchanged. The cost is the backend's: the answer's first part arrives on its own, so the layer reads it and hyper writes and flushes it apart from the rest (the Go package measured +0.13–0.16 ms of CPU per streamed light page, +40–48%, and +6–7% on the heavy page; the crate pays in its own measure). Buffered, the default, is unchanged and costs the backend least: the streamed modes trade backend CPU for an early first byte.

What is not a page goes out as the handler made it: another status or type, tower-http's `ServeDir` and `ServeFile` (they send `Accept-Ranges`), a streamed body (`Body::from_stream`, `Sse`), and a page past 8 MiB (the endpoint's own limit). A visitor gone drops the response's body, which ends the call.

The page's URL is `http://`, the `Host` header and the path and query. Behind a load balancer that terminates TLS, give the URL the visitor asked for:

```rust
let layer = mariner::MarinerLayer::from_env().request_url(|parts| format!("https://shop.example{}", parts.uri));
```

`MarinerLayer::with_pages(mariner::Pages::new(config).with_warn(|line| …))` takes a core of your own: its config, and where its warnings go.

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`Config::base`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

### An island's redirect

An app may go elsewhere while it renders on the server: a loader's `redirect()`, a guard that sends a visitor without a session to `/login`. By default the page goes out with that island left to the browser, where its app navigates. With `MARINER_ISLAND_REDIRECTS=true` (`Config::island_redirects`) the page itself is the redirect: a `302` to where the island went, with `Cache-Control: no-store`, the page's cookies and the answer's, and no body. The first island of the page that redirected decides; a redirect to the page's own URL is none. A [streamed page](#streamed-pages) has sent its status before its islands render, so it goes out as by default. With [Mariner in front](#proxy-mode) the layer passes the setting on as the response header `Mariner-Island-Redirects: 1`, which a handler can set for its own page (`1` or `0`). For code that calls `Pages::pipe` itself, `PipedPage::status()` is `302` and the headers are the redirect's; `Pages::render` has no status to give, so it gives the page.

## What is forwarded

Each call sends the page's full URL and the request headers in `forward_headers`:

| Header            | Why                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `cookie`          | The canary seed (`mariner_seed`) and the override cookie (`mariner_release`) choose each app's release |
| `mariner-release` | An override by header (`sail serve --overrides`)                                                       |
| `accept-language` | What the apps' `render()` may render by (its `request` has these headers)                              |
| `user-agent`      | The same                                                                                               |

The `Cookie` header goes as the browser sent it, your session cookie included. To send only Mariner's, set `forward_cookies` to `Some(vec!["mariner_seed".into(), "mariner_release".into()])`. Never add `authorization`.

## Failures

A missing or wrong `MARINER_RENDER_URL` (one that is not `http://` too), a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not a page (with the JSON form: not JSON of the right shape): the page goes out with its content as it was, and one warning is logged (`tracing::warn!`). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the helper's exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser (the answer's `Mariner-Island-Errors`, the JSON form's `islands`; on a streamed page Mariner logs them).

The timeout is the deadline for the answer's first byte: connecting, sending the page and Mariner's render (a buffered page) or its first part (a streamed one). Once the answer started, it is the page: it is not bounded by the timeout (Mariner's own `--render-timeout` bounds the renders), and an answer that breaks off (Mariner gone mid-page) leaves the page cut short, one warning logged, and the body ends with an error, so hyper aborts the response (the connection closed before the length it announced, or without the last chunk) and the browser and any cache see it incomplete. With the JSON form the timeout bounds the whole call: connecting, sending the page and reading the answer.

Pages are read in UTF-8 (or US-ASCII) and ISO-8859-1; a page in another charset is a failure, its islands left to the browser. An ISO-8859-1 page goes to Mariner in UTF-8 and comes back in ISO-8859-1 as it arrives, the characters it lacks as character references (and no `Content-Length`; the JSON form's page whole, with its length).

## CSP nonce

A `Content-Security-Policy` header on the response is sent with the call, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries its nonce. Set the header in the handler, or in a layer inside Mariner's (added before it in `.layer()` calls), so it is on the response the layer sees. Mariner's own scripts read the nonce from the page as described in [Content Security Policy](./csp). Give `cargo` the same nonce.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)). An `ETag` a handler sets is the page's before Mariner rendered it; compute one in a layer outside Mariner's.

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://axum.internal:8080 --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the crate renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the layer makes no call, the page keeps its `ssr` islands as the template wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`), and `Mariner-Island-Redirects: 1` with `MARINER_ISLAND_REDIRECTS`, unless it has them. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint.

## In development

`sail dev` answers the page endpoint too ([The endpoint in `sail dev`](./server-rendering#the-endpoint-in-sail-dev)): point the crate at it, and your pages render the apps from their sources.

```bash
MARINER_RENDER_URL=http://localhost:3000/cdn/_mariner/render MARINER_RENDER_TIMEOUT=6 cargo run
```

The timeout is longer because `sail dev` takes up to 5 seconds, an app's first render the longest. In the layout, load `sail dev`'s `importmap.js` before the island runtime ([the dev import map](./dev-server#the-dev-import-map)):

```jinja
{% if dev %}
  <script src="http://localhost:3000/cdn/importmap.js"></script>
  <script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
{% else %}
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
{% endif %}
```

In `sail dev` each island's `src` is the app's dev `navigator.js`, the answer is always `no-store`, and no secret is checked.

## The page endpoint

The crate is a helper and one call; this is the call, the page endpoint's pipe ([in the Server API](/api/server#the-pipe)), and [its JSON form](#the-json-form) below.

`POST /{rootBase}/_mariner/page`, answered where the render endpoint is (`sail serve --render`, `createMarinerHandler({ render })`, the Nitro module with `render`, `sail dev`), with its checks: `404` when off, `405`, `401` without the secret (`Authorization: Bearer …`), `413` past 8 MiB, `400` for a bad header, errors as `{ "error": "…" }`. The body is the page as the handler made it; the rest goes in the call's headers:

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

`Mariner-Url` is the visitor's URL, the forwarded headers go as they are (the visitor's `User-Agent`, or none: hyper sends none of its own), `Mariner-Page-*` are the page's own response headers the answer depends on, `Mariner-Base` the page base, `Mariner-Stream` the stream mode (none: buffered). Mariner renders every `ssr` island (not `stream`, not `data-mariner-rendered`) with the request, the base and the nonce, the page's cargo scripts as the call's cargo, and answers the page:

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

The crate copies the body as it arrives, sets `Cache-Control`, merges `Vary`, appends each `Set-Cookie`, passes `X-Accel-Buffering`, and logs `Mariner-Island-Errors`. A buffered answer whose island redirected names where in `Mariner-Island-Redirect`, for the page's own [redirect](#an-island-s-redirect). A page with nothing to render here comes back as it was, without `Cache-Control` or `Vary`. `mariner::PageClient::pipe` makes the call alone and gives the answer once its first part came, the rest of its body unread (hyper's `Incoming`), for a server that builds its pages another way.

### The JSON form

The pipe is the default. The crate also speaks the endpoint's JSON form ([in the Server API](/api/server#the-page-endpoint)): `MARINER_PAGE_FORM=json` (`config.form = mariner::PageForm::Json`). The page goes in a JSON object, `Content-Type: application/json`, and the answer is one, read whole:

```json
{
  "html": "<!doctype html>…",
  "request": { "url": "https://shop.example/product/1", "headers": { "cookie": "…", "accept-language": "hr" } },
  "headers": { "cache-control": "private, max-age=60", "content-security-policy": "…", "vary": "Accept-Encoding" },
  "base": "/shop"
}
```

`html` is the page, `request` the visitor's request (header names lower case), `headers` the page's own response headers the answer depends on, `base` the page base. Mariner renders the page as the pipe's buffered mode does and answers:

```json
{
  "html": "<!doctype html>… (the islands rendered, the head part in) …",
  "headers": { "cache-control": "no-store, private", "vary": "Cookie" },
  "cookies": ["mariner_seed=…; Path=/; SameSite=Lax; HttpOnly"],
  "islands": [{ "app": "cart", "id": "cart", "error": "…" }],
  "rendered": true
}
```

The crate sends `html` with its `Content-Length`, sets `cache-control`, adds `vary`'s names, appends `cookies`, and logs the `islands` with an `error`. `redirect`, when an island redirected, is where to. `rendered: false`: nothing to render here, `html` is the page as sent. `mariner::PageClient::post` makes the call alone and gives the answer as a `mariner::PageAnswer` (`islands` as `IslandResult`s).

It fits better when you want each island's outcome as data (`islands`, each with its `error` or `cached`, and `rendered`) rather than a header to parse, or when something in front of Mariner (a WAF, a proxy) refuses requests with an HTML body. It is buffered only: the page goes out once the whole answer came, the timeout bounds the whole answer, and a streamed `MARINER_STREAM` is ignored, with one warning. The pipe costs the backend less (no JSON to build or read on either side) and streams.

## Testing your app

Leave `MARINER_RENDER_URL` unset in tests: the layer then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- The page waits for the handler: a streamed body is not rendered, and the page goes to Mariner whole (what streams is the answer); [Mariner in front](./proxy) streams the site's page as it comes.
- Islands do not nest: an island's content is its fallback or its HTML.
- A redirect while an app renders does not redirect the page unless you ask for it ([An island's redirect](#an-island-s-redirect)), and never a streamed one: the island is left to the browser.
- The render service is called over `http://` only.
- UTF-8 and ISO-8859-1 pages only ([Failures](#failures)).
- The crate is not on crates.io yet ([Install](#install)).
