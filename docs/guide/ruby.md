# Rails

::: warning Experimental
The Ruby gem is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Ruby 4.0 and Rails 8.1 (Rack 3.2) and declares Ruby 3.2 and later.
:::

`mariner-fe` puts server-rendered apps in Rails pages, and in any Rack app's. A view helper writes the island tags, and a Rack middleware sends each finished page to Mariner and passes its answer on to the browser.

This page has what is particular to Rails. [From Your Backend](./backends) has what every language shares: how it works, what each setting does, streamed pages, and what happens when something fails.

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

## What you need

- Ruby 3.2 or later, and Rails 8. Any Rack 2 or 3 app works with the middleware alone. The gem needs no other gem.
- Apps built for the server, a Mariner server and the island runtime ([What You Need](./backends#what-you-need)).

## Install

The gem lives in the Mariner repository, in `integrations/ruby/`, and is not on RubyGems yet. Until it is, install it from a checkout:

```ruby
# Gemfile
gem "mariner-fe", path: "../mariner/integrations/ruby"
```

Bundler requires it after Rails, and its Railtie then adds the middleware and the view helper.

## Configuration

Set the environment variables, or `config.mariner` in `config/application.rb` (or an environment's file), which wins over them:

```ruby
config.mariner.base = "/shop"
config.mariner.forward_cookies = %w[mariner_seed mariner_release]
```

What each setting does, and its default, is on [From Your Backend](./backends#settings).

| Environment                    | `config.mariner.`                                                         |
| ------------------------------ | ------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `url`                                                                     |
| `MARINER_RENDER_SECRET`        | `secret`                                                                  |
| `MARINER_RENDER_TIMEOUT`       | `timeout`, in seconds                                                     |
| `MARINER_STREAM`               | `stream`: `"in-order"` or `"any-order"`                                   |
| `MARINER_BASE`                 | `base`                                                                    |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects`                                                        |
| `MARINER_PROXY`                | `proxy`                                                                   |
| `MARINER_PAGE_FORM`            | `form`: `"pipe"` or `"json"`                                              |
| `MARINER_RENDER_SOCKET`        | `socket`                                                                  |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer`                                                           |
| none                           | `forward_headers`: the headers to [forward](./backends#what-is-forwarded) |
| none                           | `forward_cookies`: the cookies to forward, all of them when `nil`         |

### Over a Unix socket

Set `MARINER_RENDER_SOCKET` ([what it does](./backends#over-a-unix-socket)). Nothing else is needed: `Net::HTTP` runs over the socket.

## The view helper

```erb
<%= mariner_cargo "cart", @cart_cargo, nonce: true %>

<%= mariner_island "cart", @cart, id: "cart", loading: "visible", attributes: { class: "wide" } do %>
  <p>Loading your cart…</p>
<% end %>
<%= mariner_island "reviews", ssr: false %>
```

`mariner_island(name, props = nil, fallback:, id:, src:, loading:, timeout:, ssr: true, attributes:)` writes the island's tag with `ssr` first, then `name`, `props`, `id`, `src`, `loading`, `timeout` and `attributes` (`true` writes the name alone, `false` and `nil` nothing). The props are a hash, or any object ActiveSupport encodes as a JSON object (its `as_json`), HTML-escaped in the attribute with U+2028 and U+2029 as JSON escapes ([From a Server Template](./islands#from-a-server-template)). The block is the fallback (or `fallback:`, HTML written as it is). `ssr: false` writes a client-only island.

`mariner_cargo(app, data, nonce:)` writes an app's [cargo from the backend](./ssr-cargo) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. `nonce: true` takes the request's CSP nonce, as `javascript_tag` does. Mariner sends it to the app's render, and the browser's code reads the same script.

Outside a view, `Mariner::Html.island(…)` and `Mariner::Html.cargo(…)` return the same strings.

## The middleware

In Rails there is nothing to add. The gem puts `Mariner::Middleware` at the end of Rails' stack, inside `Rack::ETag` and `Rack::ConditionalGet`, so the `ETag` is the rendered page's. In another Rack app (Sinatra, Hanami, Roda), add it yourself, inside any compression middleware:

```ruby
use Rack::Deflater
use Mariner::Middleware # Mariner::Config.from_env, or a Mariner::Config as the second argument
run App
```

[Which pages it renders](./backends#how-it-works) and what it changes on the response is the same for every backend. These go out as the app wrote them:

- `send_file` and static files (`to_path`, `Accept-Ranges`)
- a streamed body: `ActionController::Live`, `render stream: true`, or one that only responds to `each`

### Streamed pages

Set `MARINER_STREAM`, or `config.mariner.stream = "in-order"` ([the two orders and what they cost](./backends#streamed-pages)). The middleware returns a body (`Mariner::PipedPage`) whose `each` gives each part as it arrives. It has no `to_ary`, so `Rack::ETag` and the like let it pass: a streamed page has no `ETag`. The server must iterate the body on the thread that called the middleware, as Puma, Falcon and Unicorn do.

## Good to know

- **The page's URL** is `Rack::Request#url`.
- **CSP:** Rails writes the `Content-Security-Policy` header after the page is rendered, outside Mariner's middleware. So the middleware takes the request's nonce instead, the one your views use. It needs a policy and a `config.content_security_policy_nonce_generator`. `mariner_cargo(…, nonce: true)` uses the same one. In another Rack app, the response's header is used, or give the middleware `nonce: ->(env) { … }`.
- **`fresh_when` and `stale?`** in a controller decide from the template's data, before Mariner renders. A `304` there keeps the browser's copy, islands included.
- **The timeout** is counted as `Net::HTTP` counts it: each wait for bytes.
- **Warnings** go to `Rails.logger`.
- **When Mariner stops halfway**, the body's `each` raises a `Mariner::PageEndpointError`, and the server drops the connection.

## Calling Mariner yourself

For a server that makes its pages another way, without the middleware:

| Call                                                                     | What you get                                                                                                                                                                                              |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Mariner::Pages.new(config).pipe(body, headers, url:, request_headers:)` | A `Mariner::PipedPage`: the headers updated in place and the page's parts to iterate, with everything the middleware does. `status` is `302` when [an island redirected](./backends#an-island-s-redirect) |
| `Mariner::Pages.new(config).render(…)`                                   | The page's bytes, read whole                                                                                                                                                                              |
| `Mariner::PageClient.new(config).pipe(Mariner::PageCall.new(…))`         | Mariner's answer alone (`Mariner::PipedAnswer`), to `read` part by part and `close`                                                                                                                       |
| `Mariner::PageClient.new(config).post(payload)`                          | The [JSON form](./backends#the-json-form)'s answer, as a `Mariner::PageAnswer`                                                                                                                            |

## In development

```ruby
# config/environments/development.rb
config.mariner.url = "http://localhost:3000/cdn/_mariner/render"
config.mariner.timeout = 6 # sail dev takes up to 5 seconds, an app's first render the longest
```

Your pages then render the apps from their source. In the layout, load `sail dev`'s scripts while you develop ([why](./backends#while-you-develop)):

```erb
<% if Rails.env.development? %>
  <script src="http://localhost:3000/cdn/importmap.js"></script>
  <script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
<% else %>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
<% end %>
```

## Limits

- The gem is not on RubyGems yet ([Install](#install)).
- What every backend shares: [Limits](./backends#limits).
