# Axum

::: warning Experimental
The Rust crate is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Rust 1.100, Axum 0.8, minijinja 3.1 and askama 0.16, and declares Rust 1.88 and later.
:::

`mariner-fe` puts server-rendered apps in Axum pages, and in any tower service's. Helpers write the island tags (in minijinja and askama templates too), and a tower layer sends each finished page to Mariner and passes its answer on to the browser.

This page has what is particular to Axum. [From Your Backend](./backends) has what every language shares: how it works, what each setting does, streamed pages, and what happens when something fails.

```jinja
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  {{ mariner_island("catalog", {"category": category}, id="catalog-1", fallback="Loading…") }}
</body>
```

## What you need

- Rust 1.88 or later and Tokio. The layer fits Axum 0.8 and any tower-based server.
- Apps built for the server, a Mariner server and the island runtime ([What You Need](./backends#what-you-need)).
- A Mariner address that starts with `http://`. The crate has no TLS, so call Mariner on an internal address, or end TLS in front of it.

## Install

The crate lives in the Mariner repository, in `integrations/rust/`, and is not on crates.io yet. Until it is, take it from the repository (or a checkout with `path`):

```toml
# Cargo.toml
[dependencies]
mariner-fe = { git = "https://github.com/Xenossolitarius/mariner", features = ["minijinja"] }
```

The library is `mariner`. The features: `minijinja` (its functions) and `askama` (its helpers); the layer and the plain helpers need none.

## Configuration

`Config::from_env()` reads the environment. Change its fields after it:

```rust
let mut config = mariner::Config::from_env();
config.base = "/shop".into();
config.forward_cookies = Some(vec!["mariner_seed".into(), "mariner_release".into()]);
```

What each setting does, and its default, is on [From Your Backend](./backends#settings).

| Environment                    | `mariner::Config`                                                         |
| ------------------------------ | ------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `url`                                                                     |
| `MARINER_RENDER_SECRET`        | `secret`                                                                  |
| `MARINER_RENDER_TIMEOUT`       | `timeout`                                                                 |
| `MARINER_STREAM`               | `stream`: `mariner::StreamMode::InOrder` and the others                   |
| `MARINER_BASE`                 | `base`                                                                    |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects`                                                        |
| `MARINER_PROXY`                | `proxy`                                                                   |
| `MARINER_PAGE_FORM`            | `form`: `mariner::PageForm::Json` for the JSON form                       |
| `MARINER_RENDER_SOCKET`        | `socket`                                                                  |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer`: `mariner::SocketBuffer::Size(256 << 10)`                 |
| none                           | `forward_headers`: the headers to [forward](./backends#what-is-forwarded) |
| none                           | `forward_cookies`: the cookies to forward, all of them when `None`        |

### Over a Unix socket

Set `MARINER_RENDER_SOCKET` ([what it does](./backends#over-a-unix-socket)). The URL stays `http://`: an `https://` one is a failed call here too. On Windows a socket makes every call fail.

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

`cargo(app, data, nonce)` writes an app's [cargo from the backend](./ssr-cargo) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. Mariner sends it to the app's render, and the browser's code reads the same script.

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

Add it inside any compression layer: tower-http's `CompressionLayer` goes after it in the `.layer()` calls, so it wraps Mariner's. [Which pages it renders](./backends#how-it-works) and what it changes on the response is the same for every backend. The page must be whole, its size known (`Html<String>`, a template rendered to a `String`). These go out as the handler made them:

- tower-http's `ServeDir` and `ServeFile` (they send `Accept-Ranges`)
- a streamed body (`Body::from_stream`, `Sse`)
- a page past 8 MiB, the most Mariner takes

When the visitor leaves, the call to Mariner ends.

`MarinerLayer::with_pages(mariner::Pages::new(config).with_warn(|line| …))` takes a config of your own, and says where warnings go.

### Streamed pages

Set `MARINER_STREAM`, or `config.stream = mariner::StreamMode::InOrder` ([the two orders and what they cost](./backends#streamed-pages)). The response's body is Mariner's answer itself, each part handed to the server as it comes.

## Good to know

- **The page's URL** is `http://`, the `Host` header, the path and the query. Behind a load balancer that ends TLS, give the URL the visitor asked for:

  ```rust
  let layer = mariner::MarinerLayer::from_env().request_url(|parts| format!("https://shop.example{}", parts.uri));
  ```

- **CSP:** set the `Content-Security-Policy` header in the handler, or in a layer added before Mariner's in the `.layer()` calls. Give `cargo` the same nonce.
- **An `ETag`** a handler sets is the page's before Mariner rendered it. Compute one in a layer outside Mariner's.
- **Warnings** go to `tracing::warn!`.
- **When Mariner stops halfway**, the body ends with an error, and hyper closes the connection.
- **Character sets:** UTF-8 and ISO-8859-1. A page in another one is left to the browser.

## Calling Mariner yourself

For a server that makes its pages another way, without the layer:

| Call                                                      | What you get                                                                                                                                                                      |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mariner::Pages::pipe(body, &mut headers, url, &request)` | A `PipedPage`: the headers updated in place and the page's body, with everything the layer does. `status()` is `302` when [an island redirected](./backends#an-island-s-redirect) |
| `mariner::Pages::render(…)`                               | The page's bytes, read whole                                                                                                                                                      |
| `mariner::PageClient::pipe`                               | Mariner's answer alone, its body unread (hyper's `Incoming`)                                                                                                                      |
| `mariner::PageClient::post`                               | The [JSON form](./backends#the-json-form)'s answer, as a `mariner::PageAnswer`                                                                                                    |

## In development

```bash
MARINER_RENDER_URL=http://localhost:3000/cdn/_mariner/render MARINER_RENDER_TIMEOUT=6 cargo run
```

Your pages then render the apps from their source. The timeout is longer because `sail dev` takes up to 5 seconds, an app's first render the longest. In the layout, load `sail dev`'s scripts while you develop ([why](./backends#while-you-develop)):

```jinja
{% if dev %}
  <script src="http://localhost:3000/cdn/importmap.js"></script>
  <script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
{% else %}
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
{% endif %}
```

## Limits

- The Mariner server is called over `http://` only.
- UTF-8 and ISO-8859-1 pages only.
- The crate is not on crates.io yet ([Install](#install)).
- What every backend shares: [Limits](./backends#limits).
