# Spring Boot

::: warning Experimental
The Java package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Spring Boot 4.2 (Spring Framework 7, Thymeleaf 3.1, Tomcat 11) on Java 27 and declares Java 17 and later.
:::

`mariner-spring` puts server-rendered Mariner islands in Spring Boot pages (Spring MVC on servlets, Kotlin too). A Thymeleaf dialect writes the islands, and a servlet filter sends each finished page to Mariner's page endpoint in one call. The page then goes out with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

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

| Environment              | Property                  | Default                                                      |
| ------------------------ | ------------------------- | ------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `mariner.render.url`      | none: nothing rendered, the islands mount in the browser     |
| `MARINER_RENDER_SECRET`  | `mariner.render.secret`   | none (`Authorization: Bearer …` when set)                    |
| `MARINER_RENDER_TIMEOUT` | `mariner.render.timeout`  | `1.5` seconds, the whole call                                |
| `MARINER_BASE`           | `mariner.base`            | none: the page base of the apps' routes                      |
| `MARINER_PROXY`          | `mariner.proxy`           | `false`: Mariner in front for every request                  |
|                          | `mariner.forward-headers` | `cookie`, `mariner-release`, `accept-language`, `user-agent` |
|                          | `mariner.forward-cookies` | none: every cookie of the `Cookie` header                    |

`MARINER_RENDER_URL` is the render endpoint, `https://mariner.internal/cdn/_mariner/render`; the package calls its sibling, the page endpoint `…/_mariner/page`. A `MarinerPages` bean of your own replaces the one the auto-configuration makes.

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

`MarinerFilter` (order `Ordered.HIGHEST_PRECEDENCE + 10`, before Spring Security's) looks at each response. A `200` HTML response (`text/html`, or no type) to a request that is not `HEAD`, not compressed, not an attachment and not a file is held while the app writes it, its flushes too. When the page holds `<mariner-island`, the filter posts it to the page endpoint in one call, within the timeout, and sends what the endpoint answers:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`, its `Content-Length` set;
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own.

What is not held goes out as the app writes it: another status or type, a static resource (`Accept-Ranges`), a request that went asynchronous (`StreamingResponseBody`, `SseEmitter`, `DeferredResult`, `Callable`), a response committed early, and a page past 8 MiB (the endpoint's own limit). The server's compression (`server.compression.enabled`) works on what the filter sends.

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`mariner.base`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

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

A missing or wrong `MARINER_RENDER_URL`, a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not JSON of the right shape: the page goes out with its content as it was, and one warning is logged (`System.Logger` `mariner`, which Spring Boot's logging shows). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the helper's exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser.

## CSP nonce

When the page has a `Content-Security-Policy` header with a nonce, the call sends the header, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries the nonce. Mariner's own scripts read it from the page as described in [Content Security Policy](./csp). Give `#mariner.cargo` the same nonce.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)). A filter computing an `ETag` (`ShallowEtagHeaderFilter`) goes before Mariner's (an order below `Ordered.HIGHEST_PRECEDENCE + 10`), so it hashes the rendered page.

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://app.internal --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the package renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the filter makes no call, the page keeps its `ssr` islands as the template wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`) unless it has one. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint.

## In development

`sail dev` answers the page endpoint too ([The endpoint in `sail dev`](./server-rendering#the-endpoint-in-sail-dev)): point the package at it, and your pages render the apps from their sources.

```properties
# application-dev.properties
mariner.render.url=http://localhost:3000/cdn/_mariner/render
mariner.render.timeout=6
```

The timeout is longer because `sail dev` takes up to 5 seconds, an app's first render the longest. In the layout, load `sail dev`'s `importmap.js` before the island runtime ([the dev import map](./dev-server#the-dev-import-map)). In `sail dev` each island's `src` is the app's dev `navigator.js`, the answer is always `no-store`, and no secret is checked.

## The page endpoint

The package is a helper and one call, the same in every language; this is the call.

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

The package sends `html`, sets `cache-control`, adds `vary`'s names, appends `cookies`, and logs the `islands` with an `error`. `rendered: false`: nothing to render here, `html` is the page as sent.

## Testing your app

Leave `mariner.render.url` unset in tests: the filter then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- Buffered: the page waits for the call, and an asynchronous or streamed response is not rendered; [Mariner in front](./proxy) streams.
- Spring MVC on servlets only: no WebFlux.
- Islands do not nest: an island's content is its fallback or its HTML.
- A redirect while an app renders does not redirect the page: the island is left to the browser.
- The package is not on Maven Central yet ([Install](#install)).
