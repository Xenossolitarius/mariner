# Rails

::: warning Experimental
The Ruby gem is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Ruby 4.0 and Rails 8.1 (Rack 3.2) and declares Ruby 3.2 and later.
:::

`mariner-fe` puts server-rendered Mariner islands in Rails pages, and in any Rack app's. A view helper writes the islands, and a Rack middleware pipes each finished page through Mariner's page endpoint in one call. The page then goes out, as Mariner answers it, with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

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

| Environment                    | `config.mariner.`  | Default                                                                                 |
| ------------------------------ | ------------------ | --------------------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `url`              | none: nothing rendered, the islands mount in the browser                                |
| `MARINER_RENDER_SECRET`        | `secret`           | none (`Authorization: Bearer …` when set)                                               |
| `MARINER_RENDER_TIMEOUT`       | `timeout`          | `1.5` seconds, until the answer's first byte (JSON form: the whole answer)              |
| `MARINER_BASE`                 | `base`             | none: the page base of the apps' routes                                                 |
| `MARINER_STREAM`               | `stream`           | buffered; `in-order` or `any-order` (`true`): [streamed](#streamed-pages)               |
| `MARINER_PAGE_FORM`            | `form`             | `pipe`; `json`: [the JSON form](#the-json-form), buffered only                          |
| `MARINER_PROXY`                | `proxy`            | off (`1`, `true`, `on`, `yes`): Mariner in front for every request                      |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects` | off; `true`: [an island's redirect](#an-island-s-redirect) is the page's                |
| `MARINER_RENDER_SOCKET`        | `socket`           | none: TCP to the URL's host and port; else [a Unix socket](#over-a-unix-socket)         |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer`    | `128k`: a socket connection's buffers; `off`: the system's ([why](#over-a-unix-socket)) |
|                                | `forward_headers`  | `cookie`, `mariner-release`, `accept-language`, `user-agent`                            |
|                                | `forward_cookies`  | nil: every cookie of the `Cookie` header                                                |

`MARINER_RENDER_URL` is the render endpoint, `https://mariner.internal/cdn/_mariner/render`; the gem calls its sibling, the page endpoint `…/_mariner/page`.

### Over a Unix socket

With Mariner on the same machine (the same VM, or one Kubernetes pod with the socket in a volume both containers mount), the calls can go over a Unix domain socket instead of TCP: start Mariner with `sail serve --render --socket /run/mariner/mariner.sock` and set the path ([Over a Unix socket](./server-rendering#over-a-unix-socket)).

```bash
MARINER_RENDER_URL=http://localhost/cdn/_mariner/render
MARINER_RENDER_SOCKET=/run/mariner/mariner.sock
```

Every call, in either form and every stream mode, connects to that file (`Net::HTTP` over a Unix stream socket) instead of the URL's host and port, on kept connections of its own. The URL still gives the path and the `Host` header; the socket carries plain HTTP, an `https` URL's too, and no proxy of the environment (`http_proxy` and the others) applies to it. A socket that is missing or refuses is a failed call, as a closed port is. The app's user needs write permission on the socket file (`660` by default: `sail serve`'s group).

Each new connection to the socket raises its receive and send buffers to 128 KiB before it connects (`MARINER_RENDER_SOCKET_BUFFER`, `config.mariner.socket_buffer`). macOS gives a Unix socket 8 KiB buffers, against TCP's 128 KiB, so a large page would cross the socket in many small reads and cost more CPU than over TCP. A buffer that is already larger, as Linux's are (about 208 KiB), is never lowered. A size is a number of bytes, or one with `k` or `m` (`256k`, `1m`), at least 1024. `off` (or `0`) leaves the system's buffers as they are. Any other value is one warning, and the default is used. A buffer the system refuses to raise is no failed call: the connection goes on with what it has. Kept connections keep their buffers, and TCP connections are never touched.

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

The Railtie puts `Mariner::Middleware` at the end of Rails' stack, inside `Rack::ETag` and `Rack::ConditionalGet`, so the `ETag` is the rendered page's. It looks at each response. A `200` HTML response (`text/html`, or no type) to a request that is not `HEAD`, not compressed, not an attachment and not a file, whose body is complete (it responds to `to_ary`, as a rendered view's does), is the page. When it holds `<mariner-island`, the middleware posts it as it is to the page endpoint ([the pipe](#the-page-endpoint)) and sends what the endpoint answers, as it arrives:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`, its `Content-Length` set when Mariner sends one (a buffered page);
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own;
- `X-Accel-Buffering: no` on a streamed page.

A buffered answer (Mariner sends it whole, once rendered, with its `Content-Length`) is read whole and returned as an Array body, so `Rack::ETag`, `Rack::ConditionalGet` and `Rack::ContentLength` outside the middleware see the rendered page as before. A streamed answer is returned as a body (`Mariner::PipedPage`) whose `each` yields each part as it arrives and whose `close` ends the call; it has no `to_ary`, so those middlewares let it pass, and the server sends it chunked. `Net::HTTP` reads an answer inside its request's block, so the call runs in a `Fiber` that stops after the headers and after each part: the server iterates the body on the thread that called the middleware, as Puma, Falcon and Unicorn do.

`Mariner::Pages.new(config).pipe(body, headers, url:, request_headers:)` does the same for a server that holds its pages another way (a `Mariner::PipedPage`: the headers updated in place, its parts to iterate), and `render` gives the page's bytes, the answer read whole. With `MARINER_PAGE_FORM=json` both post the page in the endpoint's [JSON form](#the-json-form) instead (`pipe` gives it as one part).

### Streamed pages

With `MARINER_STREAM=in-order` (`config.mariner.stream = "in-order"`) the page comes back streamed top to bottom, each island in its place once its app's HTML is ready (what follows a slow island waits for it), visible without JavaScript. With `MARINER_STREAM=any-order` (or `true`) each island comes with its fallback at once and the apps' HTML at the end of the body as each render finishes, which the island runtime swaps in. Both send each app's stylesheet and module early, and the middleware hands each part to the server as it comes. A streamed page goes out `no-store, private` with `X-Accel-Buffering: no`, and the canary seed cookie is set for every visitor without one. Keep compression outside the middleware and no buffering proxy in front (nginx honours `X-Accel-Buffering`); Rails' `Rack::ETag` lets a streamed page pass without an `ETag`. The view's page is still rendered whole before the call: what streams is Mariner's answer.

A streamed mode's first byte leaves before any island renders: on the bench's heavy page it came after 0.7–0.9 ms instead of about 30 ms, and on the light page 31–38% sooner, with Mariner's CPU and the page's total time unchanged. The cost is the backend's: the answer's first part arrives on its own, so the middleware reads it and the server writes and flushes it apart from the rest (the Go package measured +0.13–0.16 ms of CPU per streamed light page, +40–48%, and +6–7% on the heavy page; the gem's own cost was not measured). Buffered, the default, is unchanged and costs the backend least; the streamed modes trade its CPU for an early first byte.

### The JSON form

The middleware speaks the page endpoint in two forms. The pipe, the default, sends the page as it is and passes the answer on as it arrives ([The page endpoint](#the-page-endpoint)). The JSON form posts the page inside a JSON object and reads the answer, JSON too, whole ([its call](#the-json-call)). Choose it with `MARINER_PAGE_FORM=json` (`config.mariner.form = "json"`); `pipe`, or no value, is the pipe, and any other value is the pipe with one warning when the middleware is built.

The pipe costs the backend less (no JSON to build or read on either side) and streams. The JSON form fits an app that wants each island's result as data rather than a header to parse (`Mariner::PageClient#post` gives a `Mariner::PageAnswer`: its `islands`, each with its `error` and `cached`, and `rendered`), or one whose calls to Mariner pass an intermediary (a WAF, a proxy) that refuses HTML request bodies.

The JSON form is buffered only: with `MARINER_STREAM=in-order` or `any-order` the middleware logs `Mariner: the page endpoint's JSON form is buffered only; MARINER_STREAM=in-order is ignored` once, when it is built, and sends each page whole, an Array body with its `Content-Length`. Everything else is as with the pipe: the same `Cache-Control`, `Vary` and cookies on the page, the same warning for the islands left to the browser (the answer's `islands` with an `error`), the same [failures](#failures). Its timeout bounds the whole answer.

What is not a page goes out as the app wrote it: another status or type, `send_file` and static files (`to_path`, `Accept-Ranges`), and a streamed body (`ActionController::Live`, `render stream: true`, a body that only responds to `each`).

In another Rack app (Sinatra, Hanami, Roda), add it yourself, inside any compression middleware:

```ruby
use Rack::Deflater
use Mariner::Middleware # Mariner::Config.from_env, or a Mariner::Config as the second argument
run App
```

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`config.mariner.base`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

### An island's redirect

An app may go elsewhere while it renders on the server: a loader's `redirect()`, a guard that sends a visitor without a session to `/login`. By default the page goes out with that island left to the browser, where its app navigates. With `MARINER_ISLAND_REDIRECTS=true` (`config.mariner.island_redirects`) the page itself is the redirect: a `302` to where the island went, with `Cache-Control: no-store`, the page's cookies and the answer's, and no body. The first island of the page that redirected decides; a redirect to the page's own URL is none. A [streamed page](#streamed-pages) has sent its status before its islands render, so it goes out as by default. With [Mariner in front](#proxy-mode) the middleware passes the setting on as the response header `Mariner-Island-Redirects: 1`, which a controller can set for its own page (`1` or `0`). For code that calls `pipe` itself, the `PipedPage`'s `status` is `302` and its `headers` are the redirect's; `render` has no status to give, so it gives the page.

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

A missing or wrong `MARINER_RENDER_URL`, a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not a page (with the JSON form: not JSON of the right shape, no `html`, a `headers` that is not an object of strings, …): the page goes out with its content as it was, and one warning is logged (`Rails.logger`). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the helper's exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser (the answer's `Mariner-Island-Errors`; on a streamed page Mariner logs them).

The timeout is the deadline for the answer's first byte: connecting, sending the page and Mariner's render (a buffered page) or its first part (a streamed one), as `Net::HTTP` counts it (each wait for bytes). Once the answer started, it is the page: it is not bounded by the timeout (Mariner's own `--render-timeout` bounds the renders), and an answer that breaks off (Mariner gone mid-page) leaves the page cut short, one warning logged, and a `Mariner::PageEndpointError` raised from the body's `each`, so the server drops the connection and the browser and any cache see the response incomplete. A visitor gone ends the call when the server closes the body. `Mariner::Pages#render` gives the page as far as it came. With the JSON form the timeout bounds the whole answer: connecting, sending the page and each wait for the answer's bytes, its body's too, as `Net::HTTP` counts it.

A page in a charset other than UTF-8 goes to Mariner in UTF-8 and comes back in its own charset, the characters it lacks as character references; a charset Ruby does not know, or bytes that are not of it, is a failure, its islands left to the browser.

## CSP nonce

Rails writes the `Content-Security-Policy` header in a middleware outside Mariner's, after the page is rendered. So when the app has a policy and a nonce generator (`config.content_security_policy_nonce_generator`), the middleware takes the request's nonce (the one the views use, `content_security_policy_nonce`) and sends it with the call, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries it. Mariner's own scripts read it from the page as described in [Content Security Policy](./csp). `mariner_cargo(…, nonce: true)` uses the same nonce. In another Rack app, a `Content-Security-Policy` header on the response is sent as it is, or give the middleware `nonce: ->(env) { … }`.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)). Rails' `ETag` (from `Rack::ETag`, outside the middleware) is the rendered page's (a streamed page has none); `fresh_when`/`stale?` in a controller decide from the template's data before Mariner renders, so a `304` there keeps the browser's copy, islands included.

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://rails.internal --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the gem renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the middleware makes no call, the page keeps its `ssr` islands as the view wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`), and `Mariner-Island-Redirects: 1` with `MARINER_ISLAND_REDIRECTS`, unless it has them. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint.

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

The gem is a helper and one call, the same in every language; this is the call, the page endpoint's pipe ([in the Server API](/api/server#the-pipe)), and below it [the JSON form's](#the-json-call).

`POST /{rootBase}/_mariner/page`, answered where the render endpoint is (`sail serve --render`, `createMarinerHandler({ render })`, the Nitro module with `render`, `sail dev`), with its checks: `404` when off, `405`, `401` without the secret (`Authorization: Bearer …`), `413` past 8 MiB, `400` for a bad header, errors as `{ "error": "…" }`. The body is the page as the view rendered it (in UTF-8); the rest goes in the call's headers:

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

`Mariner-Url` is the visitor's URL, the forwarded headers go as they are (the visitor's `User-Agent`, or none: never `Net::HTTP`'s), `Mariner-Page-*` are the page's own response headers the answer depends on, `Mariner-Base` the page base, `Mariner-Stream` the stream mode (none: buffered). Mariner renders every `ssr` island (not `stream`, not `data-mariner-rendered`) with the request, the base and the nonce, the page's cargo scripts as the call's cargo, and answers the page:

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

The gem passes the body on as it arrives, sets `Cache-Control`, merges `Vary`, appends each `Set-Cookie`, passes `X-Accel-Buffering`, and logs `Mariner-Island-Errors`. A buffered answer whose island redirected names where in `Mariner-Island-Redirect`, for the page's own [redirect](#an-island-s-redirect). A page with nothing to render here comes back as it was, without `Cache-Control` or `Vary`. `Mariner::PageClient.new(config).pipe(Mariner::PageCall.new(…))` makes the call alone and gives the answer (a `Mariner::PipedAnswer`) with its body unread, to `read` part by part and `close`.

### The JSON call

With `MARINER_PAGE_FORM=json` the same endpoint gets the page in JSON ([in the Server API](/api/server#the-page-endpoint)): `Content-Type: application/json`, the secret as before, and the rest in the body:

```json
{
  "html": "<!doctype html>…",
  "request": { "url": "https://shop.example/product/1", "headers": { "cookie": "…", "accept-language": "hr" } },
  "headers": { "cache-control": "private, max-age=60", "content-security-policy": "…", "vary": "Accept-Encoding" },
  "base": "/shop"
}
```

`html` is the page, `request` the visitor's URL and forwarded headers (names lower case), `headers` the page's own response headers the answer depends on, `base` the page base. Mariner renders it as it renders the pipe's buffered page and answers JSON:

```json
{
  "html": "<!doctype html>… (the islands rendered, the head part in) …",
  "headers": { "cache-control": "no-store, private", "vary": "Cookie" },
  "cookies": ["mariner_seed=…; Path=/; SameSite=Lax; HttpOnly"],
  "islands": [{ "app": "cart", "id": "cart", "error": "…" }],
  "rendered": true
}
```

The gem sends `html` (in the page's charset) with its `Content-Length`, sets `cache-control`, adds `vary`'s names, appends `cookies`, and logs the `islands` with an `error`. `redirect`, when an island redirected, is where to. `rendered: false`: nothing to render here, `html` is the page as sent. `Mariner::PageClient.new(config).post(payload)` makes the call alone and gives the answer parsed (a `Mariner::PageAnswer`: `html`, `cache_control`, `vary`, `cookies`, `islands`, `rendered`).

## Testing your app

Leave `MARINER_RENDER_URL` unset in tests: the middleware then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- The page waits for the view: a streamed response is not rendered, and the page goes to Mariner whole (what streams is the answer); [Mariner in front](./proxy) streams the site's page as it comes.
- Islands do not nest: an island's content is its fallback or its HTML.
- A redirect while an app renders does not redirect the page unless you ask for it ([An island's redirect](#an-island-s-redirect)), and never a streamed one: the island is left to the browser.
- The JSON form is buffered only ([The JSON form](#the-json-form)).
- The gem is not on RubyGems yet ([Install](#install)).
