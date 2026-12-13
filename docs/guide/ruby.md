# Rails

The `mariner-fe` gem puts the apps you built with Mariner on the pages of your Rails app, with their HTML already in the page. It works with any other Rack app too.

A view helper writes a tag where an app goes. A middleware, which the gem adds by itself, sends each finished page to a Mariner server, which fills in the tags.

<Diagram label="Your view writes the tags with mariner_island. The gem’s middleware holds the finished page and sends it to a Mariner server, which renders the apps and sends the page back with their HTML in it.">
  <Flow>
    <Box title="Your view" note="mariner_island writes the tag" />
    <Arrow label="the page" />
    <Box title="The middleware" note="holds the page" />
    <Arrow both label="apps’ HTML" />
    <Box kind="mariner" title="A Mariner server" note="renders the apps" />
  </Flow>
</Diagram>

The gem, in your `Gemfile`:

```ruby
# Gemfile
gem "mariner-fe", path: "../mariner/integrations/ruby"
```

The tag, in a view:

```erb
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  <%= mariner_island "catalog", { category: @category } do %>
    <p>Loading…</p>
  <% end %>
</body>
```

And where Mariner is, in the environment:

```bash
MARINER_RENDER_URL=https://mariner.internal/cdn/_mariner/render
MARINER_RENDER_SECRET=…
```

This page has what is particular to Rails. [From Your Backend](./backends) explains how it works, what each setting does, and what happens when something fails.

::: warning Experimental
The Ruby gem is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Ruby 4.0 and Rails 8.1 (Rack 3.2) and declares Ruby 3.2 and later.
:::

## What You Need

- Ruby 3.2 or later, and Rails 8. Any Rack 2 or 3 app works with the middleware alone. The gem needs no other gem.
- Apps built for the server, a Mariner server and the island runtime ([What You Need](./backends#what-you-need)).

## Install

The gem lives in the Mariner repository, in `integrations/ruby/`, and is not on RubyGems yet. Until it is, install it from a checkout, as above. Bundler requires it after Rails, and its Railtie then adds the middleware and the view helper.

## The View Helper

```erb
<%= mariner_island "cart", @cart, id: "cart", loading: "visible", attributes: { class: "wide" } do %>
  <p>Loading your cart…</p>
<% end %>
```

- **The second argument** is the app's props: a hash, or any object ActiveSupport encodes as a JSON object (its `as_json`).
- **The block** is the fallback. It shows until the app has its HTML, and again if it fails.
- **`id:`, `loading:`** and the others are the [island's attributes](./islands#all-attributes).
- **`ssr: false`** leaves an app to the browser: `mariner_island "reviews", ssr: false`.

`mariner_cargo` gives an app [its data](./backends#giving-an-app-its-data) for this page view. `nonce: true` takes the request's CSP nonce, as `javascript_tag` does:

```erb
<%= mariner_cargo "cart", @cart_cargo, nonce: true %>
```

## The Middleware

In Rails there is nothing to add. The gem puts `Mariner::Middleware` at the end of Rails' stack, inside `Rack::ETag` and `Rack::ConditionalGet`, so the `ETag` is the rendered page's.

It renders [the pages your app sends whole](./backends#which-pages-are-rendered). These go out as the app wrote them:

- `send_file` and static files (`to_path`, `Accept-Ranges`)
- a streamed body: `ActionController::Live`, `render stream: true`, or one that only responds to `each`

### In Another Rack App

In Sinatra, Hanami or Roda, add it yourself, inside any compression middleware:

```ruby
use Rack::Deflater
use Mariner::Middleware # Mariner::Config.from_env, or a Mariner::Config as the second argument
run App
```

## In Development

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

### Behind a Load Balancer

The apps get the page's URL from `Rack::Request#url`, which takes the scheme and the host from the `X-Forwarded-*` headers when your load balancer sends them.

## Limits

- The gem is not on RubyGems yet ([Install](#install)).
- What every backend shares: [Limits](./backends#limits).

## Advanced

### The Helpers in Detail

```ruby
mariner_island(name, props = nil, fallback:, id:, src:, loading:, timeout:, ssr: true, attributes:)
mariner_cargo(app, data, nonce:)
```

- The fallback is the block, or `fallback:`, HTML written as it is: escape what you put in it.
- In `attributes:`, `true` writes the name alone, `false` and `nil` nothing.
- Outside a view, `Mariner::Html.island(…)` and `Mariner::Html.cargo(…)` return the same strings.

[What the Helpers Write](./backends#what-the-helpers-write) has the rest.

### Streamed Pages

Set `MARINER_STREAM`, or `config.mariner.stream = "in-order"` ([the two orders](./backends#streamed-pages)). The middleware returns a body (`Mariner::PipedPage`) whose `each` gives each part as it arrives.

- It has no `to_ary`, so `Rack::ETag` and the like let it pass: a streamed page has no `ETag`.
- The server must iterate the body on the thread that called the middleware, as Puma, Falcon and Unicorn do.

### Over a Unix Socket

Set `MARINER_RENDER_SOCKET` ([what it does](./backends#over-a-unix-socket)). Nothing else is needed: `Net::HTTP` runs over the socket.

### Good to Know

- **CSP:** Rails writes the `Content-Security-Policy` header after the page is rendered, outside Mariner's middleware. So the middleware takes the request's nonce instead, the one your views use. It needs a policy and a `config.content_security_policy_nonce_generator`. `mariner_cargo(…, nonce: true)` uses the same one. In another Rack app, the response's header is used, or give the middleware `nonce: ->(env) { … }`.
- **`fresh_when` and `stale?`** in a controller decide from the template's data, before Mariner renders. A `304` there keeps the browser's copy, islands included.
- **The timeout** is counted as `Net::HTTP` counts it: each wait for bytes.
- **Warnings** go to `Rails.logger`.
- **When Mariner stops halfway**, the body's `each` raises a `Mariner::PageEndpointError`, and the server drops the connection.

### Calling Mariner Yourself

For a server that makes its pages another way, without the middleware:

| Call                                                                     | What you get                                                                                                                                                                                              |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Mariner::Pages.new(config).pipe(body, headers, url:, request_headers:)` | A `Mariner::PipedPage`: the headers updated in place and the page's parts to iterate, with everything the middleware does. `status` is `302` when [an island redirected](./backends#an-island-s-redirect) |
| `Mariner::Pages.new(config).render(…)`                                   | The page's bytes, read whole                                                                                                                                                                              |
| `Mariner::PageClient.new(config).pipe(Mariner::PageCall.new(…))`         | Mariner's answer alone (`Mariner::PipedAnswer`), to `read` part by part and `close`                                                                                                                       |
| `Mariner::PageClient.new(config).post(payload)`                          | The [JSON form](./backends#the-json-form)'s answer, as a `Mariner::PageAnswer`                                                                                                                            |
