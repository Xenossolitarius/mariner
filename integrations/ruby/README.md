# mariner-fe for Ruby

Mariner islands in Rails (and any Rack) pages: a view helper that writes the island tags and an app's cargo script,
and a Rack middleware that pipes each page holding islands through Mariner's page endpoint
(`POST /{rootBase}/_mariner/page`), which renders its `ssr` islands on the server and answers the page itself, passed
on to the browser as it arrives (or posts it in the endpoint's JSON form, `MARINER_PAGE_FORM=json`). In Rails a
Railtie adds both.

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
(`ActionController::Live`) nor a file (`send_file`, `Accept-Ranges`), and holds `<mariner-island`, it pipes it through
the page endpoint: the page's bytes as the call's body, the request's URL (`Mariner-Url`), the forwarded headers as
they are, the page's `Cache-Control`, `Content-Security-Policy` (in Rails, the request's nonce) and `Vary`
(`Mariner-Page-*`), the page base (`Mariner-Base`) and the stream mode (`Mariner-Stream`) as headers, and sends the
answer, the page itself: its `Cache-Control`, its `Vary` names added to the page's, its cookies after the page's own,
`X-Accel-Buffering`. A buffered answer is read whole and goes out as an Array body with its `Content-Length` (so
`Rack::ETag` and `Rack::ConditionalGet` see the rendered page); a streamed one (`MARINER_STREAM`: `in-order`,
`any-order`) goes out as a body whose `each` yields each part as it arrives. With `MARINER_ISLAND_REDIRECTS` a buffered
page whose island redirected while it rendered goes out as a `302` to where the island went (`Cache-Control: no-store`,
the page's cookies and the answer's, no body) in place of the page. Any failure before the answer's first
byte (no URL, the network, the timeout, a status other than `200`, an answer that is not a page) sends the page as it
was, every `<mariner-island ssr ` made `<mariner-island `, so those islands mount in the browser, and logs one warning
(`Rails.logger`). After it the answer is the page: one that breaks off leaves it cut short, one warning, and an error
raised from the body's `each`, so the server drops the connection. With Mariner in front (`sail serve --proxy`: the
request's `Mariner-Proxy` header, or `MARINER_PROXY`) it calls nothing and adds `Mariner-Base` when one is configured,
and `Mariner-Island-Redirects: 1` with `MARINER_ISLAND_REDIRECTS`.

The pipe is the default form. With `MARINER_PAGE_FORM=json` (`config.mariner.form = "json"`) the middleware posts the
page in the endpoint's JSON form instead, as the gem did before the pipe: the page in `html`, the request, the page's
headers and the base in the JSON, the answer's `html` sent with its `Content-Length`, its `headers` and `cookies`
applied, each island's `error` logged in one warning; the same fallback when the call fails, its timeout the deadline
for the whole answer. It is buffered only: a streamed `MARINER_STREAM` is logged once, when the middleware is built,
and ignored; any value of `MARINER_PAGE_FORM` but `pipe` and `json` is the pipe, with one warning. The JSON form fits
an app that wants each island's result as data (`Mariner::PageClient#post` gives a `Mariner::PageAnswer`: `islands`
with `error` and `cached`, `rendered`), or one whose calls pass an intermediary (a WAF, a proxy) that refuses HTML
request bodies; the pipe costs less and streams.

## Configuration

| Environment                    | `config.mariner.`  | Default                                                      |
| ------------------------------ | ------------------ | ------------------------------------------------------------ |
| `MARINER_RENDER_URL`           | `url`              | none: nothing rendered, the islands mount in the browser     |
| `MARINER_RENDER_SECRET`        | `secret`           | none (`Authorization: Bearer …` when set)                    |
| `MARINER_RENDER_TIMEOUT`       | `timeout`          | `1.5` seconds                                                |
| `MARINER_RENDER_SOCKET`        | `socket`           | none: TCP to the URL's host and port                         |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer`    | `128k`; `off`: the system's                                  |
| `MARINER_BASE`                 | `base`             | none: the page base of the apps' routes                      |
| `MARINER_STREAM`               | `stream`           | buffered; `in-order`, or `any-order` (`true`): streamed      |
| `MARINER_PAGE_FORM`            | `form`             | `pipe`; `json`: the JSON form, buffered only                 |
| `MARINER_PROXY`                | `proxy`            | off: Mariner in front for every request                      |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects` | off: an island's redirect left to its app in the browser     |
|                                | `forward_headers`  | `cookie`, `mariner-release`, `accept-language`, `user-agent` |
|                                | `forward_cookies`  | nil: every cookie of the `Cookie` header                     |

`config.mariner.*` wins over the environment. The timeout is the deadline for the answer's first byte (the JSON form:
for the whole answer).
`MARINER_RENDER_URL` is the render endpoint
(`http://localhost:3000/mariner/_mariner/render`); the page endpoint is its sibling, `…/_mariner/page`. Outside Rails,
`use Mariner::Middleware, Mariner::Config.from_env(forward_cookies: %w[mariner_seed mariner_release])`.

`MARINER_RENDER_SOCKET` is the path of a Unix domain socket Mariner listens on (`sail serve --render --socket <path>`,
Mariner and the app on one host or in one pod): every call, in either form and every stream mode, connects there
instead of the URL's host and port, on kept connections of its own. The URL still gives the path and the `Host` header
(`MARINER_RENDER_URL=http://localhost/mariner/_mariner/render`); the socket carries plain HTTP, also for an `https`
URL, and no proxy of the environment (`http_proxy` and the others) applies to it. A socket that is missing or refuses
is a failed call, as a closed port is.

`MARINER_RENDER_SOCKET_BUFFER` is the size each new connection to the socket raises its receive and send buffers to
before it connects, where the system's are smaller: `128k` (131072 bytes) by default; a number of bytes, or one with `k`
or `m` (`256k`, `1m`; `kb`, `kib`, `mb`, `mib` too), at least 1024; `off` (`0`, `none`, `false`, `no`) the system's
as they are. macOS gives a Unix socket 8 KiB buffers (TCP gets 128 KiB), so a large page crosses it in many small reads;
Linux's larger ones (about 208 KiB) are never lowered. Any other value is one warning and the default; a buffer that
cannot be raised is one warning per process, never a failed call. Kept connections keep their buffers; TCP connections
are never touched.

## Tests

```bash
bundle config set --local path vendor/bundle && bundle install
bundle exec rake test
```

The unit tests run against `integrations/fixtures/page-endpoint.mjs` (Node), the JSON form's beside the pipe's.
`test/integration_test.rb` runs against a real endpoint, the pipe in each stream mode and the JSON form, when
`MARINER_RENDER_URL` is set (`MARINER_TEST_APP`, default `tides`), over `MARINER_RENDER_SOCKET` when that is set too.
The socket tests start a second fake on a socket in `Dir.tmpdir`.
