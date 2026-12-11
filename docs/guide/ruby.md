# Rails

::: warning Experimental
The Ruby gem is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Ruby 4.0 and Rails 8.1 (Rack 3.2) and declares Ruby 3.2 and later.
:::

`mariner-fe` puts server-rendered Mariner islands in Rails pages, and in any Rack app's. A view helper writes the islands, and a Rack middleware sends each finished page to Mariner's page endpoint in one call. The page then goes out with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

```erb
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  <%= mariner_island "catalog", { category: @category }, id: "catalog-1" do %>
    <p>Loading…</p>
  <% end %>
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

- Ruby 3.2 or later; Rails 8 for the Railtie (any Rack 2 or 3 app for the middleware). The gem uses the standard library only (`Net::HTTP` for the call, on a connection kept for the next page view).
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), served by `sail serve --render` (or `createMarinerHandler({ render })`, the Nitro module with `render`), with `SAIL_RENDER_SECRET` set. Rails calls it from the server, so it can be on an internal address. `--render-origin` is the origin the browser loads the build from.
- The island runtime on the page (`mariner-island.js` from the build, [Islands](./islands)).

## Install

The gem lives in the Mariner repository, in `integrations/ruby/`, and is not on RubyGems yet. Until it is, install it from a checkout:

```ruby
# Gemfile
gem "mariner-fe", path: "../mariner/integrations/ruby"
```

Bundler requires it after Rails, and its Railtie then adds the middleware and the view helper.

## Configuration

The environment's variables, or `config.mariner` in `config/application.rb` (or an environment's file), which wins over them:

```ruby
config.mariner.base = "/shop"
config.mariner.forward_cookies = %w[mariner_seed mariner_release]
```

| Environment              | `config.mariner.` | Default                                                            |
| ------------------------ | ----------------- | ------------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `url`             | none: nothing rendered, the islands mount in the browser           |
| `MARINER_RENDER_SECRET`  | `secret`          | none (`Authorization: Bearer …` when set)                          |
| `MARINER_RENDER_TIMEOUT` | `timeout`         | `1.5` seconds                                                      |
| `MARINER_BASE`           | `base`            | none: the page base of the apps' routes                            |
| `MARINER_PROXY`          | `proxy`           | off (`1`, `true`, `on`, `yes`): Mariner in front for every request |
|                          | `forward_headers` | `cookie`, `mariner-release`, `accept-language`, `user-agent`       |
|                          | `forward_cookies` | nil: every cookie of the `Cookie` header                           |

`MARINER_RENDER_URL` is the render endpoint, `https://mariner.internal/cdn/_mariner/render`; the gem calls its sibling, the page endpoint `…/_mariner/page`.

## The view helper

```erb
<%= mariner_cargo "cart", @cart_cargo, nonce: true %>

<%= mariner_island "cart", @cart, id: "cart", loading: "visible", attributes: { class: "wide" } do %>
  <p>Loading your cart…</p>
<% end %>
<%= mariner_island "reviews", ssr: false %>
```

`mariner_island(name, props = nil, fallback:, id:, src:, loading:, timeout:, ssr: true, attributes:)` writes the island's tag with `ssr` first, then `name`, `props`, `id`, `src`, `loading`, `timeout` and `attributes` (`true` writes the name alone, `false` and `nil` nothing). The props are a hash, or any object ActiveSupport encodes as a JSON object (its `as_json`), HTML-escaped in the attribute with U+2028 and U+2029 as JSON escapes ([From a Server Template](./islands#from-a-server-template)). The block is the fallback (or `fallback:`, HTML written as it is). `ssr: false` writes a client-only island.

`mariner_cargo(app, data, nonce:)` writes an app's [cargo from the backend](./server-rendering#cargo-from-the-backend) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. `nonce: true` takes the request's CSP nonce, as `javascript_tag` does. Mariner sends it to the app's render, and the browser's code reads the same script.

Outside a view, `Mariner::Html.island(…)` and `Mariner::Html.cargo(…)` return the same strings.

## The middleware

The Railtie puts `Mariner::Middleware` at the end of Rails' stack, inside `Rack::ETag` and `Rack::ConditionalGet`, so the `ETag` is the rendered page's. It looks at each response. A `200` HTML response (`text/html`, or no type) to a request that is not `HEAD`, not compressed, not an attachment and not a file, whose body is complete (it responds to `to_ary`, as a rendered view's does), is the page. When it holds `<mariner-island`, the middleware posts it to the page endpoint in one call, within the timeout, and sends what the endpoint answers:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`, its `Content-Length` set;
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own.

What is not a page goes out as the app wrote it: another status or type, `send_file` and static files (`to_path`, `Accept-Ranges`), and a streamed body (`ActionController::Live`, `render stream: true`, a body that only responds to `each`).

In another Rack app (Sinatra, Hanami, Roda), add it yourself, inside any compression middleware:

```ruby
use Rack::Deflater
use Mariner::Middleware # Mariner::Config.from_env, or a Mariner::Config as the second argument
run App
```

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`config.mariner.base`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

## What is forwarded

Each call sends the page's full URL (`Rack::Request#url`) and the request headers in `forward_headers`:

| Header            | Why                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `cookie`          | The canary seed (`mariner_seed`) and the override cookie (`mariner_release`) choose each app's release |
| `mariner-release` | An override by header (`sail serve --overrides`)                                                       |
| `accept-language` | What the apps' `render()` may render by (its `request` has these headers)                              |
| `user-agent`      | The same                                                                                               |

The `Cookie` header goes as the browser sent it, Rails' session cookie included. To send only Mariner's, set `config.mariner.forward_cookies = %w[mariner_seed mariner_release]`. Never add `authorization`.

## Failures

A missing or wrong `MARINER_RENDER_URL`, a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not JSON of the right shape: the page goes out with its content as it was, and one warning is logged (`Rails.logger`). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the helper's exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser.

The timeout is `Net::HTTP`'s: it bounds connecting, sending and each wait for bytes, not the whole call.

## CSP nonce

Rails writes the `Content-Security-Policy` header in a middleware outside Mariner's, after the page is rendered. So when the app has a policy and a nonce generator (`config.content_security_policy_nonce_generator`), the middleware takes the request's nonce (the one the views use, `content_security_policy_nonce`) and sends it with the call, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries it. Mariner's own scripts read it from the page as described in [Content Security Policy](./csp). `mariner_cargo(…, nonce: true)` uses the same nonce. In another Rack app, a `Content-Security-Policy` header on the response is sent as it is, or give the middleware `nonce: ->(env) { … }`.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)). Rails' `ETag` (from `Rack::ETag`, outside the middleware) is the rendered page's; `fresh_when`/`stale?` in a controller decide from the template's data before Mariner renders, so a `304` there keeps the browser's copy, islands included.

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://rails.internal --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the gem renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the middleware makes no call, the page keeps its `ssr` islands as the view wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`) unless it has one. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint.

## In development

`sail dev` answers the page endpoint too ([The endpoint in `sail dev`](./server-rendering#the-endpoint-in-sail-dev)): point the gem at it, and your pages render the apps from their sources.

```ruby
# config/environments/development.rb
config.mariner.url = "http://localhost:3000/cdn/_mariner/render"
config.mariner.timeout = 6 # sail dev takes up to 5 seconds, an app's first render the longest
```

In the layout, load `sail dev`'s `importmap.js` before the island runtime ([the dev import map](./dev-server#the-dev-import-map)):

```erb
<% if Rails.env.development? %>
  <script src="http://localhost:3000/cdn/importmap.js"></script>
  <script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
<% else %>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
<% end %>
```

In `sail dev` each island's `src` is the app's dev `navigator.js`, the answer is always `no-store`, and no secret is checked.

## The page endpoint

The gem is a helper and one call, the same in every language; this is the call.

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

The gem sends `html`, sets `cache-control`, adds `vary`'s names, appends `cookies`, and logs the `islands` with an `error`. `rendered: false`: nothing to render here, `html` is the page as sent.

## Testing your app

Leave `MARINER_RENDER_URL` unset in tests: the middleware then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- Buffered: the page waits for the call, and a streamed response is not rendered; [Mariner in front](./proxy) streams.
- Islands do not nest: an island's content is its fallback or its HTML.
- A redirect while an app renders does not redirect the page: the island is left to the browser.
- The gem is not on RubyGems yet ([Install](#install)).
