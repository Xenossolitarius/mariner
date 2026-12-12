# Spring Boot

::: warning Experimental
The Java package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Spring Boot 4.2 (Spring Framework 7, Thymeleaf 3.1, Tomcat 11) on Java 27 and declares Java 17 and later.
:::

`mariner-spring` puts server-rendered apps in Spring Boot pages (Spring MVC on servlets, with Java or Kotlin). A Thymeleaf dialect writes the island tags, and a servlet filter sends each finished page to Mariner and passes its answer on to the browser.

This page has what is particular to Spring Boot. [From Your Backend](./backends) has what every language shares: how it works, what each setting does, streamed pages, and what happens when something fails.

```html
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  <th:block th:utext="${#mariner.island('catalog', props, {fallback: '<p>Loading…</p>', id: 'catalog-1'})}"></th:block>
</body>
```

## What you need

- Java 17 or later, and Spring Boot 4 with Spring MVC on a servlet container. WebFlux is not supported.
- Apps built for the server, a Mariner server and the island runtime ([What You Need](./backends#what-you-need)).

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

Set the environment variables or the properties. Spring Boot binds one to the other, so either works. What each setting does, and its default, is on [From Your Backend](./backends#settings).

| Environment                    | Property                                                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `mariner.render.url`                                                                                                        |
| `MARINER_RENDER_SECRET`        | `mariner.render.secret`                                                                                                     |
| `MARINER_RENDER_TIMEOUT`       | `mariner.render.timeout`, in seconds                                                                                        |
| `MARINER_STREAM`               | `mariner.stream`: `in-order` or `any-order`                                                                                 |
| `MARINER_BASE`                 | `mariner.base`                                                                                                              |
| `MARINER_ISLAND_REDIRECTS`     | `mariner.island-redirects`                                                                                                  |
| `MARINER_PROXY`                | `mariner.proxy`                                                                                                             |
| `MARINER_PAGE_FORM`            | `mariner.page.form`: `pipe` or `json`                                                                                       |
| `MARINER_RENDER_SOCKET`        | `mariner.render.socket`                                                                                                     |
| `MARINER_RENDER_SOCKET_BUFFER` | `mariner.render.socket-buffer`                                                                                              |
| none                           | `mariner.forward-headers`: the headers to [forward](./backends#what-is-forwarded)                                           |
| none                           | `mariner.forward-cookies`: the cookies to forward, all of them when not set. Only Mariner's: `mariner_seed,mariner_release` |

A `MarinerPages` bean of your own replaces the one the auto-configuration makes.

### Over a Unix socket

Set `MARINER_RENDER_SOCKET` ([what it does](./backends#over-a-unix-socket)), and add Jetty's client to the app. The JDK's HTTP client cannot connect to a Unix socket, so these calls go through Jetty's. Spring Boot manages its version:

```xml
<dependency>
  <groupId>org.eclipse.jetty</groupId>
  <artifactId>jetty-client</artifactId>
</dependency>
```

It is loaded only when a socket is set. With a socket and no Jetty on the class path you get one warning at start-up, and every app starts in the browser.

## Thymeleaf

```html
<th:block th:utext="${#mariner.cargo('cart', cartCargo, cspNonce)}"></th:block>

<th:block
  th:utext="${#mariner.island('cart', cart, {fallback: '<p>Loading your cart…</p>', id: 'cart', loading: 'visible', attributes: {'class': 'wide'}})}"
></th:block>
<th:block th:utext="${#mariner.island('reviews', null, {ssr: false})}"></th:block>
```

`#mariner.island(name, props[, options])` writes the island's tag with `ssr` first, then `name`, `props`, `id`, `src`, `loading`, `timeout` and `attributes` (`true` writes the name alone, `false` and `null` nothing). The props are any object Jackson writes as a JSON object (a map, a record, a bean), HTML-escaped in the attribute with U+2028 and U+2029 as JSON escapes ([From a Server Template](./islands#from-a-server-template)). The options are `fallback` (HTML your template made, written as it is: escape what you put in it), `id`, `src`, `loading`, `timeout`, `ssr` (`false`: a client-only island) and `attributes`. Write it with `th:utext`: the helper escapes, and `th:text` would escape the tag itself.

`#mariner.cargo(app, data[, nonce])` writes an app's [cargo from the backend](./ssr-cargo) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. Mariner sends it to the app's render, and the browser's code reads the same script.

Other template engines (FreeMarker, Mustache, JSP) print what `IslandTag.island(…)` and `IslandTag.cargo(…)` return, unescaped, from a model attribute, or write the tag as the [Islands guide](./islands#from-a-server-template) shows, with `ssr` as its first attribute (the form the failure path recognizes).

## The filter

The auto-configuration adds `MarinerFilter`, so there is nothing to register. Its order is `Ordered.HIGHEST_PRECEDENCE + 10`, before Spring Security's. [Which pages it renders](./backends#how-it-works) and what it changes on the response is the same for every backend. These go out as the app writes them:

- a static resource (`Accept-Ranges`)
- a request that went asynchronous: `StreamingResponseBody`, `SseEmitter`, `DeferredResult`, `Callable`
- a response that was committed early
- a page past 8 MiB, the most Mariner takes

The server's compression (`server.compression.enabled`) works on what the filter sends, so you can leave it on.

### Streamed pages

Set `MARINER_STREAM`, or `mariner.stream=in-order` ([the two orders and what they cost](./backends#streamed-pages)). The filter flushes each part to the browser as it comes, and the request's thread copies the page until it ends.

## Good to know

- **The page's URL** is `getRequestURL()` and the query. Behind a load balancer, set `server.forward-headers-strategy`, so the URL has the visitor's scheme and host.
- **Warnings** go to the `System.Logger` named `mariner`, which Spring Boot's logging shows.
- **When Mariner stops halfway**, the filter throws a `PageEndpointException` (an `IOException`) out of `doFilter`, and Tomcat closes the connection. Tomcat logs that exception too. Spring Boot's error handling finds the response committed and writes nothing into it.
- **A filter that computes an `ETag`** (`ShallowEtagHeaderFilter`) goes before Mariner's: give it an order below `Ordered.HIGHEST_PRECEDENCE + 10`, so it hashes the rendered page.
- **Character sets:** every one the JDK can read and write. A page that is not UTF-8 goes out without a `Content-Length`.
- **CSP:** give `#mariner.cargo` your page's nonce.

## Calling Mariner yourself

For code that makes its pages another way, without the filter:

| Call                                                   | What you get                                                                                                                                                                                                |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MarinerPages.pipe(page, header, url, requestHeaders)` | A `PipedPage`: the headers to set, then `writeTo` an output stream, with everything the filter does. `redirect()` is where to send the visitor when [an island redirected](./backends#an-island-s-redirect) |
| `MarinerPages.render(…)`                               | The page's bytes, read whole                                                                                                                                                                                |
| `PageClient.pipe(PageCall)`                            | Mariner's answer alone (`HttpResponse<InputStream>`), its body unread                                                                                                                                       |
| `PageClient.post(payload)`                             | The [JSON form](./backends#the-json-form)'s answer, as a `PageAnswer`                                                                                                                                       |

## In development

```properties
# application-dev.properties
mariner.render.url=http://localhost:3000/cdn/_mariner/render
mariner.render.timeout=6
```

Your pages then render the apps from their source. The timeout is longer because `sail dev` takes up to 5 seconds, an app's first render the longest. The layout loads `sail dev`'s scripts instead of the build's ([While You Develop](./backends#while-you-develop)).

## Limits

- Spring MVC on servlets only: no WebFlux.
- The package is not on Maven Central yet ([Install](#install)).
- What every backend shares: [Limits](./backends#limits).
