# integrations/java (mariner-spring)

The Maven library that renders Mariner islands in Spring Boot pages through the page endpoint (`POST /{rootBase}/_mariner/page`, answered where the render endpoint is: `sail serve --render`, `createMarinerHandler({ render })`, the Nitro module, `sail dev`). Server rendering is **experimental**, and so is this package. User guide: `docs/guide/java.md`; the contract is the page endpoint's (the guide's "The page endpoint" section).

Not a pnpm workspace and not on Maven Central (`mariner-fe:mariner-spring`, Java package `mariner.spring`). Spring Boot 4.2 as the parent (Spring Framework 7, Jackson 3 `tools.jackson`, Thymeleaf 3.1, Tomcat 11 in the tests), Java 17 (`java.version`); built and tested with OpenJDK 27 and Maven 3.10 from Homebrew (`export PATH=/opt/homebrew/opt/openjdk/bin:$PATH`). Kotlin apps use it as it is. CI: the `java` job of `.github/workflows/integrations.yml`.

## Files

- `MarinerConfig.java`: the record (`url`, `secret`, `timeout` seconds, `base`, `proxy`, `forwardHeaders` lower case, `forwardCookies` null for all), `fromEnv()` with the Laravel package's names, `pageUrl()` (the trailing `/render` replaced with `/page`; empty otherwise: a failure), `with*`
- `IslandTag.java`, `IslandOptions.java`: `island(name, props, options)` (`ssr` first, `name`, `props` (Jackson's JSON, an object or an `IllegalArgumentException`, U+2028/U+2029 escaped, then HTML-escaped), `id`, `src`, `loading`, `timeout`, the extra attributes (names checked, the helper's own skipped, `true` the name alone)), `cargo(app, data, nonce)` (as `embeddedCargo`), `escapeHtml`; `IslandOptions.of(map)` for templates
- `PageClient.java`: the JDK's `HttpClient` (HTTP/1.1, no redirects, a connect timeout), `sendAsync` waited for at most the timeout (the whole call; an `HttpTimeoutException` is the same failure), `Authorization: Bearer`; a refused connection to a host whose addresses are all loopback (`localhost`) tried again at each other address, within the same timeout (the JDK's client takes the first address, `127.0.0.1`, and Node listens on `::1` alone for `localhost`); `PageAnswer.java` (`parse`: the answer checked), `PageEndpointException.java`
- `MarinerPages.java`: the core (`render(body, responseHeader, url, requestHeaders)` → `PageResult`: the body and what to change, `cacheControl`, the merged `vary`, `cookies`; never throws: any failure `withoutSsr` and one warning through the `warn` consumer, default `System.Logger` `mariner`), `isPage` (not `HEAD`, `200`, HTML or no type, not an attachment, not compressed, no `Accept-Ranges` but `none`), `proxied`, `proxyBase`
- `MarinerFilter.java`: a `jakarta.servlet.Filter` and `Ordered` (`HIGHEST_PRECEDENCE + 10`); `HeldResponse` holds every write and flush (the `Content-Length` the app sets too) until the chain returned; a request that went asynchronous (`StreamingResponseBody`, SSE), a committed response, or a body past `MAX_HELD` (8 MiB, the endpoint's own limit) is released as it is and streams on; a page goes through `MarinerPages` and its result is written with `Content-Length`. `ProxyResponse` adds `Mariner-Base` before the first write
- `thymeleaf/MarinerDialect.java`, `MarinerExpressions.java`: `#mariner.island(…)`, `#mariner.cargo(…)` for `th:utext`
- `MarinerProperties.java` (`mariner.render.url|secret|timeout`, `mariner.base`, `mariner.proxy`, `mariner.forward-headers`, `mariner.forward-cookies`: the environment's `MARINER_RENDER_URL` and the rest bind as Spring Boot maps them), `MarinerAutoConfiguration.java` (listed in `META-INF/spring/…AutoConfiguration.imports`: `MarinerPages` unless one is defined, the filter in a servlet app, the dialect with Thymeleaf)

## Tests

```bash
mvn test     # 34 tests, 1 skipped without MARINER_RENDER_URL
```

`PageEndpointFixture` starts `integrations/fixtures/page-endpoint.mjs` once per JVM (`NODE`, else `node`; skipped without it) and reads its echo. `IslandTagTest` (9): the tag and the script, quotes, `<`, `>`, `&`, `</script`, U+2028/U+2029, non-ASCII read back, options from a template's map. `MarinerPagesTest` (20): the answer applied, what a call sends, configurable forwarding, props and cargo read back by the fake, the islands' warning, no call without an island, proxy mode, which responses are pages, nine failures (the timeout's within 1.2 s), the page URL, the environment. `MarinerFilterTest` (4): a Spring Boot app on a random port (`app/TestApp.java`, `templates/page.html`, `static/static-page.html`) over HTTP: a Thymeleaf page and a `@ResponseBody` page rendered, a `StreamingResponseBody`, a 404, JSON, a static file and `HEAD` passing, proxy mode. `MarinerFilterFailureTest` (1): a wrong secret. `IntegrationTest`: against a real endpoint when `MARINER_RENDER_URL` is set.

## Rules

- Never take the page down: `MarinerPages.render` never throws.
- Escape as `docs/guide/islands.md` says; `IslandTagTest` checks the read-back.
- Keep heavy builds light on the shared machine: `mvn -T 2`.
- A change to the page endpoint's JSON changes `PageAnswer`, `MarinerPages.render`, the fixture and every other package.
