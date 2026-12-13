# Spring Boot

The `mariner-spring` package puts the apps you built with Mariner on the pages of your Spring Boot app, with their HTML already in the page. It works with Spring MVC on servlets, in Java or Kotlin.

A Thymeleaf dialect writes a tag where an app goes. A servlet filter, which Spring Boot adds by itself, sends each finished page to a Mariner server, which fills in the tags.

<Diagram label="Your Thymeleaf template writes the tags with #mariner.island. The filter holds the finished page and sends it to a Mariner server, which renders the apps and sends the page back with their HTML in it.">
  <Flow>
    <Box title="Your template" note="#mariner.island writes the tag" />
    <Arrow label="the page" />
    <Box title="The filter" note="holds the page" />
    <Arrow both label="apps’ HTML" />
    <Box kind="mariner" title="A Mariner server" note="renders the apps" />
  </Flow>
</Diagram>

The package, in your `pom.xml`:

```xml
<dependency>
  <groupId>mariner-fe</groupId>
  <artifactId>mariner-spring</artifactId>
  <version>0.1.0-SNAPSHOT</version>
</dependency>
```

The tag, in a Thymeleaf template (`props` is an attribute of your model):

```html
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  <th:block th:utext="${#mariner.island('catalog', props, {fallback: '<p>Loading…</p>'})}"></th:block>
</body>
```

And where Mariner is, in `application.properties` (or the environment):

```properties
mariner.render.url=https://mariner.internal/cdn/_mariner/render
mariner.render.secret=…
```

This page has what is particular to Spring Boot. [From Your Backend](./backends) explains how it works, what each setting does, and what happens when something fails.

::: warning Experimental
The Java package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Spring Boot 4.2 (Spring Framework 7, Thymeleaf 3.1, Tomcat 11) on Java 27 and declares Java 17 and later.
:::

## What You Need

- Java 17 or later, and Spring Boot 4 with Spring MVC on a servlet container. WebFlux is not supported.
- Apps built for the server, a Mariner server and the island runtime ([What You Need](./backends#what-you-need)).

## Install

The package lives in the Mariner repository, in `integrations/java/`, and is not on Maven Central yet. Until it is, install it from a checkout into your local repository, then add the dependency above:

```bash
cd ../mariner/integrations/java && mvn install
```

Spring Boot's auto-configuration then registers `MarinerPages`, the filter (in a servlet web app) and the Thymeleaf dialect (with Thymeleaf).

## Thymeleaf

```html
<th:block
  th:utext="${#mariner.island('cart', cart, {fallback: '<p>Loading your cart…</p>', id: 'cart', loading: 'visible', attributes: {'class': 'wide'}})}"
></th:block>
```

- **The second argument** is the app's props: any object Jackson writes as a JSON object (a map, a record, a bean).
- **`fallback`** shows until the app has its HTML, and again if it fails. It is HTML, written as it is: escape what you put in it.
- **`id`, `loading`** and the others are the [island's attributes](./islands#all-attributes).
- **`ssr: false`** leaves an app to the browser: `#mariner.island('reviews', null, {ssr: false})`.

Write it with `th:utext`. The helper escapes, and `th:text` would escape the tag itself.

`#mariner.cargo` gives an app [its data](./backends#giving-an-app-its-data) for this page view:

```html
<th:block th:utext="${#mariner.cargo('cart', cartCargo, cspNonce)}"></th:block>
```

### Other Template Engines

FreeMarker, Mustache and JSP print what `IslandTag.island(…)` and `IslandTag.cargo(…)` return, unescaped, from a model attribute. Or write the tag as the [Islands guide](./islands#from-a-server-template) shows, with `ssr` as its first attribute.

## The Filter

The auto-configuration adds `MarinerFilter`, so there is nothing to register. Its order is `Ordered.HIGHEST_PRECEDENCE + 10`, before Spring Security's.

It renders [the pages your app sends whole](./backends#which-pages-are-rendered). These go out as the app writes them:

- a static resource (`Accept-Ranges`)
- a request that went asynchronous: `StreamingResponseBody`, `SseEmitter`, `DeferredResult`, `Callable`
- a response that was committed early
- a page past 8 MiB, the most Mariner takes

The server's compression (`server.compression.enabled`) works on what the filter sends, so you can leave it on.

## In Development

```properties
# application-dev.properties
mariner.render.url=http://localhost:3000/cdn/_mariner/render
mariner.render.timeout=6
```

Your pages then render the apps from their source. The timeout is longer because `sail dev` takes up to 5 seconds, an app's first render the longest. The layout loads `sail dev`'s scripts instead of the build's ([While You Develop](./backends#while-you-develop)).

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

### Behind a Load Balancer

The apps get the page's URL from `getRequestURL()` and the query. Set `server.forward-headers-strategy`, so it has the visitor's scheme and host.

## Limits

- Spring MVC on servlets only: no WebFlux.
- The package is not on Maven Central yet ([Install](#install)).
- What every backend shares: [Limits](./backends#limits).

## Advanced

### The Helpers in Detail

```txt
#mariner.island(name, props[, options])
#mariner.cargo(app, data[, nonce])
```

- The options are `fallback`, `id`, `src`, `loading`, `timeout`, `ssr` and `attributes`.
- In `attributes`, `true` writes the name alone, `false` and `null` nothing.

[What the Helpers Write](./backends#what-the-helpers-write) has the rest.

### Streamed Pages

Set `MARINER_STREAM`, or `mariner.stream=in-order` ([the two orders](./backends#streamed-pages)). The filter flushes each part to the browser as it comes, and the request's thread copies the page until it ends.

### Over a Unix Socket

Set `MARINER_RENDER_SOCKET` ([what it does](./backends#over-a-unix-socket)), and add Jetty's client to the app. The JDK's HTTP client cannot connect to a Unix socket, so these calls go through Jetty's. Spring Boot manages its version:

```xml
<dependency>
  <groupId>org.eclipse.jetty</groupId>
  <artifactId>jetty-client</artifactId>
</dependency>
```

It is loaded only when a socket is set. With a socket and no Jetty on the class path you get one warning at start-up, and every app starts in the browser.

### Good to Know

- **Warnings** go to the `System.Logger` named `mariner`, which Spring Boot's logging shows.
- **When Mariner stops halfway**, the filter throws a `PageEndpointException` (an `IOException`) out of `doFilter`, and Tomcat closes the connection. Tomcat logs that exception too. Spring Boot's error handling finds the response committed and writes nothing into it.
- **A filter that computes an `ETag`** (`ShallowEtagHeaderFilter`) goes before Mariner's: give it an order below `Ordered.HIGHEST_PRECEDENCE + 10`, so it hashes the rendered page.
- **Character sets:** every one the JDK can read and write. A page that is not UTF-8 goes out without a `Content-Length`.
- **CSP:** give `#mariner.cargo` your page's nonce.

### Calling Mariner Yourself

For code that makes its pages another way, without the filter:

| Call                                                   | What you get                                                                                                                                                                                                |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MarinerPages.pipe(page, header, url, requestHeaders)` | A `PipedPage`: the headers to set, then `writeTo` an output stream, with everything the filter does. `redirect()` is where to send the visitor when [an island redirected](./backends#an-island-s-redirect) |
| `MarinerPages.render(…)`                               | The page's bytes, read whole                                                                                                                                                                                |
| `PageClient.pipe(PageCall)`                            | Mariner's answer alone (`HttpResponse<InputStream>`), its body unread                                                                                                                                       |
| `PageClient.post(payload)`                             | The [JSON form](./backends#the-json-form)'s answer, as a `PageAnswer`                                                                                                                                       |
