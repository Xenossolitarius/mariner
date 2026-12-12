# Spring Boot

::: warning Experimental
The Java package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Spring Boot 4.2 (Spring Framework 7, Thymeleaf 3.1, Tomcat 11) on Java 27 and declares Java 17 and later.
:::

`mariner-spring` puts server-rendered Mariner islands in Spring Boot pages (Spring MVC on servlets, Kotlin too). A Thymeleaf dialect writes the islands, and a servlet filter pipes each finished page through Mariner's page endpoint: one call that sends the page as it is and copies Mariner's answer to the browser as it arrives. The page then goes out with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

```html
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  <th:block th:utext="${#mariner.island('catalog', props, {fallback: '<p>Loading…</p>', id: 'catalog-1'})}"></th:block>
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

- Java 17 or later, Spring Boot 4 (Jackson 3) with Spring MVC on a servlet container. WebFlux is not supported.
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), served by `sail serve --render` (or `createMarinerHandler({ render })`, the Nitro module with `render`), with `SAIL_RENDER_SECRET` set. Your app calls it from the server, so it can be on an internal address. `--render-origin` is the origin the browser loads the build from.
- The island runtime on the page (`mariner-island.js` from the build, [Islands](./islands)).

## Install

The package lives in the Mariner repository, in `integrations/java/`, and is not on Maven Central yet. Until it is, install it from a checkout into your local repository:

```bash
cd ../mariner/integrations/java && mvn install
```

```xml
<dependency>
  <groupId>mariner-fe</groupId>
  <artifactId>mariner-spring</artifactId>
  <version>0.1.0-SNAPSHOT</version>
</dependency>
```

Spring Boot's auto-configuration then registers `MarinerPages`, the filter (in a servlet web app) and the Thymeleaf dialect (with Thymeleaf).

## Configuration

Spring Boot binds the environment's names to the properties (`MARINER_RENDER_URL` is `mariner.render.url`), so either works.

| Environment                    | Property                       | Default                                                                                    |
| ------------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------ |
| `MARINER_RENDER_URL`           | `mariner.render.url`           | none: nothing rendered, the islands mount in the browser                                   |
| `MARINER_RENDER_SECRET`        | `mariner.render.secret`        | none (`Authorization: Bearer …` when set)                                                  |
| `MARINER_RENDER_TIMEOUT`       | `mariner.render.timeout`       | `1.5` seconds, until the answer's first byte (the JSON form: the whole answer)             |
| `MARINER_BASE`                 | `mariner.base`                 | none: the page base of the apps' routes                                                    |
| `MARINER_STREAM`               | `mariner.stream`               | buffered; `in-order` or `any-order` (`true`): [streamed](#streamed-pages)                  |
| `MARINER_PAGE_FORM`            | `mariner.page.form`            | `pipe`; `json`: [the JSON form](#the-json-form), buffered only                             |
| `MARINER_PROXY`                | `mariner.proxy`                | `false`: Mariner in front for every request                                                |
| `MARINER_ISLAND_REDIRECTS`     | `mariner.island-redirects`     | `false`; `true`: [an island's redirect](#an-island-s-redirect) is the page's               |
| `MARINER_RENDER_SOCKET`        | `mariner.render.socket`        | none: TCP to the URL's host and port; else [a Unix socket](#over-a-unix-socket)            |
| `MARINER_RENDER_SOCKET_BUFFER` | `mariner.render.socket-buffer` | `128k`: a socket's buffers at least that ([why](#over-a-unix-socket)); `off`: the system's |
|                                | `mariner.forward-headers`      | `cookie`, `mariner-release`, `accept-language`, `user-agent`                               |
|                                | `mariner.forward-cookies`      | none: every cookie of the `Cookie` header                                                  |

`MARINER_RENDER_URL` is the render endpoint, `https://mariner.internal/cdn/_mariner/render`; the package calls its sibling, the page endpoint `…/_mariner/page`. A `MarinerPages` bean of your own replaces the one the auto-configuration makes.

### Over a Unix socket

With Mariner on the same machine (the same VM, or one Kubernetes pod with the socket in a volume both containers mount), the calls can go over a Unix domain socket instead of TCP: start Mariner with `sail serve --render --socket /run/mariner/mariner.sock` and set the path ([Over a Unix socket](./server-rendering#over-a-unix-socket)).

```bash
MARINER_RENDER_URL=http://localhost/cdn/_mariner/render
MARINER_RENDER_SOCKET=/run/mariner/mariner.sock
```

Every call, in both forms and every stream mode, connects to that file. The URL keeps its path, and its host (and port, when it has one) is only the `Host` header; the name is never looked up. An `https` URL is called as `http` there (the socket has no TLS). The socket's connections are kept apart from the TCP ones, and no proxy applies to them (`http.proxyHost`, the `ProxySelector`, `HTTP_PROXY`). The failures and the timeout are as over TCP: a socket that is not there or that refuses leaves the islands to the browser, with one warning.

The JDK's HTTP client cannot connect to a Unix domain socket, so these calls go through Jetty's (Java 16+ Unix-domain channels, no native code). Add it to the app; Spring Boot manages its version:

```xml
<dependency>
  <groupId>org.eclipse.jetty</groupId>
  <artifactId>jetty-client</artifactId>
</dependency>
```

It is an optional dependency of the package, loaded only when a socket is set: without a socket nothing changes and the calls use the JDK's client. A socket set without Jetty on the class path is one warning at start-up, and every page leaves its islands to the browser.

Each new connection to the socket gets receive and send buffers of 128 KiB where the system gives less. macOS gives a Unix socket 8 KiB (TCP gets 128 KiB), so a large page would cross it in many small pieces. Linux's defaults are larger (about 208 KiB) and are never lowered. `MARINER_RENDER_SOCKET_BUFFER` (`mariner.render.socket-buffer`) sets the size: bytes, or a number with `k` or `m` (`256k`), at least 1024. `off` (or `0`) leaves the system's buffers as they are. A value it cannot read is one warning, then 128 KiB. The buffers are set before the connection is made, and a kept connection keeps them; TCP calls are not touched.

## Thymeleaf

```html
<th:block th:utext="${#mariner.cargo('cart', cartCargo, cspNonce)}"></th:block>

<th:block
  th:utext="${#mariner.island('cart', cart, {fallback: '<p>Loading your cart…</p>', id: 'cart', loading: 'visible', attributes: {'class': 'wide'}})}"
></th:block>
<th:block th:utext="${#mariner.island('reviews', null, {ssr: false})}"></th:block>
```

`#mariner.island(name, props[, options])` writes the island's tag with `ssr` first, then `name`, `props`, `id`, `src`, `loading`, `timeout` and `attributes` (`true` writes the name alone, `false` and `null` nothing). The props are any object Jackson writes as a JSON object (a map, a record, a bean), HTML-escaped in the attribute with U+2028 and U+2029 as JSON escapes ([From a Server Template](./islands#from-a-server-template)). The options are `fallback` (HTML your template made, written as it is: escape what you put in it), `id`, `src`, `loading`, `timeout`, `ssr` (`false`: a client-only island) and `attributes`. Write it with `th:utext`: the helper escapes, and `th:text` would escape the tag itself.

`#mariner.cargo(app, data[, nonce])` writes an app's [cargo from the backend](./server-rendering#cargo-from-the-backend) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. Mariner sends it to the app's render, and the browser's code reads the same script.

Other template engines (FreeMarker, Mustache, JSP) print what `IslandTag.island(…)` and `IslandTag.cargo(…)` return, unescaped, from a model attribute, or write the tag as the [Islands guide](./islands#from-a-server-template) shows, with `ssr` as its first attribute (the form the failure path recognizes).

## The filter

`MarinerFilter` (order `Ordered.HIGHEST_PRECEDENCE + 10`, before Spring Security's) looks at each response. A `200` HTML response (`text/html`, or no type) to a request that is not `HEAD`, not compressed, not an attachment and not a file is held while the app writes it, its flushes too. When the page holds `<mariner-island`, the filter posts it as it is to the page endpoint ([the pipe](#the-page-endpoint)) and sends what the endpoint answers, as it arrives:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`, its `Content-Length` set when Mariner sends one (a buffered page);
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own;
- `X-Accel-Buffering: no` on a streamed page.

A buffered answer is copied as it arrives too, never read whole first. `MarinerPages.pipe(page, header, url, requestHeaders)` does the same for code that holds its pages another way (a `PipedPage`: the headers to set, then `writeTo` an output stream), and `MarinerPages.render` gives the page's bytes (the answer read whole). With `MARINER_PAGE_FORM=json` the filter posts the page in [the JSON form](#the-json-form) instead and sends the answer's page whole, with its `Content-Length`; both methods take the form from the config.

### Streamed pages

With `MARINER_STREAM=in-order` (`mariner.stream=in-order`) the page comes back streamed top to bottom, each island in its place once its app's HTML is ready (what follows a slow island waits for it), visible without JavaScript. With `MARINER_STREAM=any-order` (or `true`) each island comes with its fallback at once and the apps' HTML at the end of the body as each render finishes, which the island runtime swaps in. Both send each app's stylesheet and module early, and the filter flushes each part to the browser as it comes. A streamed page goes out `no-store, private` with `X-Accel-Buffering: no`, chunked, and the canary seed cookie is set for every visitor without one. Leave compression to the server (`server.compression.enabled` works on what the filter sends) and put no buffering proxy in front (nginx honours `X-Accel-Buffering`). The app's page is still held whole before the call: what streams is Mariner's answer. The request's thread copies it until it ends. [The JSON form](#the-json-form) is buffered only: with it a streamed `MARINER_STREAM` is logged once at start-up and ignored.

A streamed mode sends the page's first byte before any island renders: on the bench's heavy page it fell from about 30 ms to 0.7–0.9 ms, and on the light page it came 31–38% sooner, while Mariner's CPU and the page's total time stay the same. The backend pays for it: the first part arrives on its own, so the filter reads, writes and flushes it apart from the rest (the Go package measured +0.13–0.16 ms of CPU per streamed light page, +40–48%, and +6–7% on the heavy page; this package pays in its own measure). Buffered, the default, is unchanged and costs the backend least; the streamed modes trade backend CPU for an early first byte.

What is not held goes out as the app writes it: another status or type, a static resource (`Accept-Ranges`), a request that went asynchronous (`StreamingResponseBody`, `SseEmitter`, `DeferredResult`, `Callable`), a response committed early, and a page past 8 MiB (the endpoint's own limit). The server's compression (`server.compression.enabled`) works on what the filter sends.

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`mariner.base`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

### An island's redirect

An app may go elsewhere while it renders on the server: a loader's `redirect()`, a guard that sends a visitor without a session to `/login`. By default the page goes out with that island left to the browser, where its app navigates. With `MARINER_ISLAND_REDIRECTS=true` (`mariner.island-redirects`) the page itself is the redirect: a `302` to where the island went, with `Cache-Control: no-store`, the page's cookies and the answer's, and no body. The first island of the page that redirected decides; a redirect to the page's own URL is none. A [streamed page](#streamed-pages) has sent its status before its islands render, so it goes out as by default. With [Mariner in front](#proxy-mode) the filter passes the setting on as the response header `Mariner-Island-Redirects: 1`, which a controller can set for its own page (`1` or `0`). For code that calls `MarinerPages.pipe` itself, `PipedPage.redirect()` is where to send the visitor (the body is empty then; null: a page); `MarinerPages.render` gives the page.

## What is forwarded

Each call sends the page's full URL (`getRequestURL()` and the query) and the request headers in `mariner.forward-headers`:

| Header            | Why                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `cookie`          | The canary seed (`mariner_seed`) and the override cookie (`mariner_release`) choose each app's release |
| `mariner-release` | An override by header (`sail serve --overrides`)                                                       |
| `accept-language` | What the apps' `render()` may render by (its `request` has these headers)                              |
| `user-agent`      | The same                                                                                               |

The `Cookie` header goes as the browser sent it, the session cookie included. To send only Mariner's, set `mariner.forward-cookies=mariner_seed,mariner_release`. Never add `authorization`. Behind a proxy, set `server.forward-headers-strategy` so the URL has the visitor's scheme and host.

## Failures

A missing or wrong `MARINER_RENDER_URL`, a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not a page: the page goes out with its content as it was, and one warning is logged (`System.Logger` `mariner`, which Spring Boot's logging shows). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the helper's exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser (the answer's `Mariner-Island-Errors`; on a streamed page Mariner logs them).

The timeout is the deadline for the answer's first byte: connecting, sending the page and Mariner's render (a buffered page) or its first part (a streamed one); in the JSON form, for the whole answer. Once the answer started, it is the page: it is not bounded by the timeout (Mariner's own `--render-timeout` bounds the renders), and an answer that breaks off (Mariner gone mid-page) leaves the page cut short, one warning logged. The filter then throws a `PageEndpointException` (an `IOException`) out of `doFilter`, and the servlet container ends the committed response without its end: Tomcat closes the connection, so the browser and any cache see it incomplete. Tomcat logs that exception too, and Spring Boot's error handling finds the response committed and writes nothing into it.

Pages are read in their `Content-Type`'s charset (UTF-8 when it names none); one the JDK cannot read and write is a failure, its islands left to the browser. A page in another charset than UTF-8 goes to Mariner in UTF-8 and comes back in its own charset, the characters it lacks as character references, without a `Content-Length` (the server chunks it).

## CSP nonce

When the page has a `Content-Security-Policy` header with a nonce, the call sends the header, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries the nonce. Mariner's own scripts read it from the page as described in [Content Security Policy](./csp). Give `#mariner.cargo` the same nonce.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)). A filter computing an `ETag` (`ShallowEtagHeaderFilter`) goes before Mariner's (an order below `Ordered.HIGHEST_PRECEDENCE + 10`), so it hashes the rendered page.

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://app.internal --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the package renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the filter makes no call, the page keeps its `ssr` islands as the template wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`), and `Mariner-Island-Redirects: 1` with `MARINER_ISLAND_REDIRECTS`, unless it has them. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint.

## In development

`sail dev` answers the page endpoint too ([The endpoint in `sail dev`](./server-rendering#the-endpoint-in-sail-dev)): point the package at it, and your pages render the apps from their sources.

```properties
# application-dev.properties
mariner.render.url=http://localhost:3000/cdn/_mariner/render
mariner.render.timeout=6
```

The timeout is longer because `sail dev` takes up to 5 seconds, an app's first render the longest. In the layout, load `sail dev`'s `importmap.js` before the island runtime ([the dev import map](./dev-server#the-dev-import-map)). In `sail dev` each island's `src` is the app's dev `navigator.js`, the answer is always `no-store`, and no secret is checked.

## The page endpoint

The package is a helper and one call; this is the call, the page endpoint's pipe ([in the Server API](/api/server#the-pipe), with the endpoint's JSON form beside it).

`POST /{rootBase}/_mariner/page`, answered where the render endpoint is (`sail serve --render`, `createMarinerHandler({ render })`, the Nitro module with `render`, `sail dev`), with its checks: `404` when off, `405`, `401` without the secret (`Authorization: Bearer …`), `413` past 8 MiB, `400` for a bad header, errors as `{ "error": "…" }`. The body is the page as the app wrote it; the rest goes in the call's headers:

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
cookie: …
accept-language: hr
user-agent: …

<!doctype html>…
```

`Mariner-Url` is the visitor's URL, the forwarded headers go as they are (the visitor's `User-Agent`, or an empty one when none is forwarded: the JDK's client adds its own, `Java-http-client/…`, to a call without one), `Mariner-Page-*` are the page's own response headers the answer depends on, `Mariner-Base` the page base, `Mariner-Stream` the stream mode (none: buffered). Mariner renders every `ssr` island (not `stream`, not `data-mariner-rendered`) with the request, the base and the nonce, the page's cargo scripts as the call's cargo, and answers the page:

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

The package copies the body as it arrives, sets `Cache-Control`, merges `Vary`, appends each `Set-Cookie`, passes `X-Accel-Buffering`, and logs `Mariner-Island-Errors`. A buffered answer whose island redirected names where in `Mariner-Island-Redirect`, for the page's own [redirect](#an-island-s-redirect). A page with nothing to render here comes back as it was, without `Cache-Control` or `Vary`. `PageClient.pipe(PageCall)` makes the call alone and gives the answer (`HttpResponse<InputStream>`) with its body unread, for code that builds its pages another way.

### The JSON form

The pipe is the default. The package also speaks the endpoint's JSON form ([in the Server API](/api/server#the-page-endpoint)), as it did before the pipe: set `MARINER_PAGE_FORM=json` (`mariner.page.form=json`; any other value than `pipe` or `json` is the pipe, with one warning). It is the better fit when the backend wants each island's result as data (`islands`, each with its `error` and `cached`, and `rendered`) rather than a header to parse, or when the calls pass an intermediary (a WAF, a proxy) that refuses HTML request bodies. The pipe costs the backend less and streams.

The JSON form is buffered only: with `MARINER_STREAM=in-order` or `any-order` the package logs one warning at start-up (`Mariner: the JSON form is buffered only; MARINER_STREAM=in-order is ignored`) and buffers. The call is JSON in and out (`Content-Type: application/json`, the same secret and checks):

```json
{
  "html": "<!doctype html>…",
  "request": { "url": "https://shop.example/product/1", "headers": { "cookie": "…", "accept-language": "hr" } },
  "headers": { "cache-control": "private, max-age=60", "content-security-policy": "…", "vary": "Accept-Encoding" },
  "base": "/shop"
}
```

`html` is the page (read in its charset), `request` the visitor's URL and the forwarded headers (names lower case), `headers` the page's own response headers the answer depends on, `base` the page base. Mariner renders it as the pipe's buffered page and answers:

```json
{
  "html": "<!doctype html>… (the islands rendered, the head part in) …",
  "headers": { "cache-control": "no-store, private", "vary": "Cookie" },
  "cookies": ["mariner_seed=…; Path=/; SameSite=Lax; HttpOnly"],
  "islands": [{ "app": "cart", "id": "cart", "error": "…" }],
  "rendered": true
}
```

The filter sends `html` in the page's charset (a character the charset lacks as `?`) with its `Content-Length`, sets `cache-control`, adds `vary`'s names to the page's `Vary`, appends `cookies`, and logs the `islands` with an `error` in one warning. `redirect`, when an island redirected, is where to. `rendered: false`: nothing to render here, `html` is the page as sent. The timeout is the deadline for the whole answer. A failure (no URL, the network, the timeout, an error status, an answer that is not JSON of the right shape) leaves the islands to the browser as the pipe's do. `PageClient.post(payload)` makes the call alone and gives the checked answer (`PageAnswer`).

## Testing your app

Leave `mariner.render.url` unset in tests: the filter then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- The page waits for the app: an asynchronous or streamed response is not rendered, and the page goes to Mariner whole (what streams is the answer); [Mariner in front](./proxy) streams the site's page as it comes.
- Spring MVC on servlets only: no WebFlux.
- Islands do not nest: an island's content is its fallback or its HTML.
- A redirect while an app renders does not redirect the page unless you ask for it ([An island's redirect](#an-island-s-redirect)), and never a streamed one: the island is left to the browser.
- The package is not on Maven Central yet ([Install](#install)).
