# Axum

The `mariner-fe` crate puts the apps you built with Mariner on the pages of your Axum server, with their HTML already in the page. It works with any other tower service too.

A helper, for minijinja, askama or your own code, writes a tag where an app goes. A tower layer sends each finished page to a Mariner server, which fills in the tags.

<Diagram label="Your template writes the tags with mariner_island. The layer holds the finished page and sends it to a Mariner server, which renders the apps and sends the page back with their HTML in it.">
  <Flow>
    <Box title="Your template" note="mariner_island writes the tag" />
    <Arrow label="the page" />
    <Box title="The layer" note="holds the page" />
    <Arrow both label="apps’ HTML" />
    <Box kind="mariner" title="A Mariner server" note="renders the apps" />
  </Flow>
</Diagram>

The layer, and a page made with minijinja:

```rust
use axum::{Router, extract::Path, response::Html, routing::get};
use minijinja::{Environment, context};

async fn shop(Path(category): Path<String>) -> Html<String> {
    let mut env = Environment::new();
    mariner::minijinja::add_to_environment(&mut env); // mariner_island() in your templates
    env.add_template("shop.html", include_str!("../templates/shop.html")).unwrap();
    let page = env.get_template("shop.html").unwrap();
    Html(page.render(context! { category }).unwrap())
}

#[tokio::main]
async fn main() {
    let app = Router::new()
        .route("/shop/{category}", get(shop))
        .layer(mariner::MarinerLayer::from_env());
    let listener = tokio::net::TcpListener::bind("0.0.0.0:8080").await.unwrap();
    axum::serve(listener, app).await.unwrap();
}
```

The tag, in the template:

```jinja
<!-- templates/shop.html -->
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  {{ mariner_island("catalog", {"category": category}, fallback="Loading…") }}
</body>
```

And where Mariner is, in the environment:

```bash
MARINER_RENDER_URL=http://mariner.internal:3000/cdn/_mariner/render
MARINER_RENDER_SECRET=…
```

This page has what is particular to Axum. [From Your Backend](./backends) explains how it works, what each setting does, and what happens when something fails.

::: warning Experimental
The Rust crate is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Rust 1.100, Axum 0.8, minijinja 3.1 and askama 0.16, and declares Rust 1.88 and later.
:::

## What You Need

- Rust 1.88 or later and Tokio. The layer fits Axum 0.8 and any tower-based server.
- A Mariner address that starts with `http://`. The crate has no TLS, so call Mariner on an internal address, or end TLS in front of it.
- Apps built for the server, a Mariner server and the island runtime ([What You Need](./backends#what-you-need)).

## Install

The crate lives in the Mariner repository, in `integrations/rust/`, and is not on crates.io yet. Until it is, take it from the repository (or a checkout with `path`):

```toml
# Cargo.toml
[dependencies]
mariner-fe = { git = "https://github.com/Xenossolitarius/mariner", features = ["minijinja"] }
```

In code the library is `mariner`. The features are `minijinja` (its functions) and `askama` (its helpers). The layer and the plain helpers need none.

## The Helpers

The same two helpers come in three forms. The first writes an island, the tag an app goes into. The second gives an app [its data](./backends#giving-an-app-its-data) for this page view.

### minijinja

```rust
let mut env = minijinja::Environment::new();
mariner::minijinja::add_to_environment(&mut env);
```

Then, in the template:

```jinja
{{ mariner_cargo("cart", cart_cargo, nonce) }}

{{ mariner_island("cart", cart, id="cart", loading="visible", class="wide", fallback="Loading your cart…") }}
```

- **The second argument** is the app's props, `none` for none.
- **`fallback`** shows until the app has its HTML, and again if it fails. It is escaped unless it is safe (`|safe`, markup).
- **`id`, `loading`** and the others are the [island's attributes](./islands#all-attributes). Any other keyword is an extra attribute. For names like `data-track`, `attributes` takes a map.
- **`ssr=false`** leaves an app to the browser: `mariner_island("reviews", none, ssr=false)`.

For a fallback with markup in it, `mariner_island_start` writes the start tag only, and your template the rest:

```jinja
{{ mariner_island_start("cart", cart, attributes={"data-track": "cart"}) }}<p>Loading your cart…</p></mariner-island>
```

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

The functions are `island`, `island_with`, `island_start`, `island_start_with` and `cargo`. `?` turns a helper's error (props that are not a JSON object) into the template's.

### In Rust Code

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

Here `fallback` is HTML written as it is, and `client_only: true` leaves an app to the browser.

## The Layer

```rust
use axum::{Router, routing::get};

let app = Router::new()
    .route("/product/{id}", get(product))
    .layer(mariner::MarinerLayer::from_env());
```

Add it inside any compression layer: tower-http's `CompressionLayer` goes after it in the `.layer()` calls, so it wraps Mariner's.

It renders [the pages your handlers send whole](./backends#which-pages-are-rendered), their size known (`Html<String>`, a template rendered to a `String`). These go out as the handler made them:

- tower-http's `ServeDir` and `ServeFile` (they send `Accept-Ranges`)
- a streamed body (`Body::from_stream`, `Sse`)
- a page past 8 MiB, the most Mariner takes

When the visitor leaves, the call to Mariner ends.

## In Development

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

## Configuration

`Config::from_env()` reads the environment. Change its fields after it, and give the layer a config of your own with `MarinerLayer::new(config)`:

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

### Behind a Load Balancer

The apps get the page's URL from the request: `http://`, the `Host` header, the path and the query. When a load balancer ends TLS, give the URL the visitor asked for:

```rust
let layer = mariner::MarinerLayer::from_env().request_url(|parts| format!("https://shop.example{}", parts.uri));
```

## Limits

- The Mariner server is called over `http://` only.
- UTF-8 and ISO-8859-1 pages only.
- The crate is not on crates.io yet ([Install](#install)).
- What every backend shares: [Limits](./backends#limits).

## Advanced

### The Helpers in Detail

- The props are anything `Serialize` that serializes to a JSON object (`&()` or `None` for none).
- `attributes` are written in order. `true` or `""` writes the name alone, `false` nothing.
- `island_start(name, props, options)` writes the start tag only: the template writes the fallback and `</mariner-island>`.
- minijinja's functions return safe strings, and askama's return `askama::filters::Safe`, so a template writes them as they are.

[What the Helpers Write](./backends#what-the-helpers-write) has the rest.

### Streamed Pages

Set `MARINER_STREAM`, or `config.stream = mariner::StreamMode::InOrder` ([the two orders](./backends#streamed-pages)). The response's body is Mariner's answer itself, each part handed to the server as it comes.

### Over a Unix Socket

Set `MARINER_RENDER_SOCKET` ([what it does](./backends#over-a-unix-socket)). The URL stays `http://`: an `https://` one is a failed call here too. On Windows a socket makes every call fail.

### Good to Know

- **CSP:** set the `Content-Security-Policy` header in the handler, or in a layer added before Mariner's in the `.layer()` calls. Give `cargo` the same nonce.
- **An `ETag`** a handler sets is the page's before Mariner rendered it. Compute one in a layer outside Mariner's.
- **Warnings** go to `tracing::warn!`. To send them elsewhere, make the layer with `MarinerLayer::with_pages(mariner::Pages::new(config).with_warn(|line| …))`.
- **When Mariner stops halfway**, the body ends with an error, and hyper closes the connection.
- **Character sets:** UTF-8 and ISO-8859-1. A page in another one is left to the browser.

### Calling Mariner Yourself

For a server that makes its pages another way, without the layer:

| Call                                                      | What you get                                                                                                                                                                      |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mariner::Pages::pipe(body, &mut headers, url, &request)` | A `PipedPage`: the headers updated in place and the page's body, with everything the layer does. `status()` is `302` when [an island redirected](./backends#an-island-s-redirect) |
| `mariner::Pages::render(…)`                               | The page's bytes, read whole                                                                                                                                                      |
| `mariner::PageClient::pipe`                               | Mariner's answer alone, its body unread (hyper's `Incoming`)                                                                                                                      |
| `mariner::PageClient::post`                               | The [JSON form](./backends#the-json-form)'s answer, as a `mariner::PageAnswer`                                                                                                    |
