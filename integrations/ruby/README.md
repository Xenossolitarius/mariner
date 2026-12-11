# mariner-fe for Ruby

Mariner islands in Rails (and any Rack) pages: a view helper that writes the island tags and an app's cargo script,
and a Rack middleware that sends each page holding islands to Mariner's page endpoint
(`POST /{rootBase}/_mariner/page`), which renders its `ssr` islands on the server. In Rails a Railtie adds both.

Server rendering is **experimental**, and so is this gem. Guide: [docs/guide/ruby.md](../../docs/guide/ruby.md).
Not on RubyGems: install it from a checkout (`gem "mariner-fe", path: "../mariner/integrations/ruby"`). Ruby 3.2+,
the standard library only (`Net::HTTP` for the call); Rails 8 for the Railtie.

## Views

```erb
<%= mariner_cargo "cart", @cart_cargo, nonce: true %>

<%= mariner_island "cart", @cart, id: "cart" do %>
  <p>Loading…</p>
<% end %>
```

`mariner_island(name, props = nil, fallback:, id:, src:, loading:, timeout:, ssr: true, attributes:)` writes
`<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart"><p>Loading…</p></mariner-island>`: `ssr`
first (`ssr: false` for a client-only island), the props (a hash, or anything ActiveSupport encodes as a JSON object)
in the attribute, HTML-escaped (U+2028 and U+2029 as JSON escapes), the block's HTML (or `fallback:`) as the fallback.
`mariner_cargo(app, data, nonce:)` writes the app's cargo for this page view as
`<script type="application/json" data-mariner="cargo" data-app="cart">`, `<` as a JSON escape (`nonce: true`: the
request's CSP nonce). Outside Rails: `Mariner::Html.island(…)` and `Mariner::Html.cargo(…)`.

## The middleware

The Railtie puts `Mariner::Middleware` at the end of the stack (inside `Rack::ETag`); in another Rack app,
`use Mariner::Middleware`. On a `200` HTML response whose body is complete (`to_ary`), neither streamed
(`ActionController::Live`) nor a file (`send_file`, `Accept-Ranges`), and holds `<mariner-island`, it posts the page
(with the request's URL and forwarded headers, the page's `Cache-Control`, `Content-Security-Policy` (in Rails, the
request's nonce) and `Vary`, the page base) to the page endpoint within the timeout, and sends the answer: its HTML
(`Content-Length` set), its `Cache-Control`, its `Vary` names added to the page's, its cookies after the page's own.
Any failure (no URL, the network, the timeout, a status other than `200`, an answer that is not one) sends the page as
it was, every `<mariner-island ssr ` made `<mariner-island `, so those islands mount in the browser, and logs one
warning (`Rails.logger`). With Mariner in front (`sail serve --proxy`: the request's `Mariner-Proxy` header, or
`MARINER_PROXY`) it calls nothing and adds `Mariner-Base` when one is configured.

## Configuration

| Environment              | `config.mariner.` | Default                                                      |
| ------------------------ | ----------------- | ------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `url`             | none: nothing rendered, the islands mount in the browser     |
| `MARINER_RENDER_SECRET`  | `secret`          | none (`Authorization: Bearer …` when set)                    |
| `MARINER_RENDER_TIMEOUT` | `timeout`         | `1.5` seconds                                                |
| `MARINER_BASE`           | `base`            | none: the page base of the apps' routes                      |
| `MARINER_PROXY`          | `proxy`           | off: Mariner in front for every request                      |
|                          | `forward_headers` | `cookie`, `mariner-release`, `accept-language`, `user-agent` |
|                          | `forward_cookies` | nil: every cookie of the `Cookie` header                     |

`config.mariner.*` wins over the environment. `MARINER_RENDER_URL` is the render endpoint
(`http://localhost:3000/mariner/_mariner/render`); the page endpoint is its sibling, `…/_mariner/page`. Outside Rails,
`use Mariner::Middleware, Mariner::Config.from_env(forward_cookies: %w[mariner_seed mariner_release])`.

## Tests

```bash
bundle config set --local path vendor/bundle && bundle install
bundle exec rake test
```

The unit tests run against `integrations/fixtures/page-endpoint.mjs` (Node). `test/integration_test.rb` runs against a
real endpoint when `MARINER_RENDER_URL` is set (`MARINER_TEST_APP`, default `tides`).
