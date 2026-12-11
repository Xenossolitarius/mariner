# mariner-spring

Mariner islands in Spring Boot pages: a Thymeleaf dialect (`#mariner`) that writes the island tags and an app's cargo
script, and a servlet filter that sends each page holding islands to Mariner's page endpoint
(`POST /{rootBase}/_mariner/page`), which renders its `ssr` islands on the server. Kotlin apps use it as it is.

Server rendering is **experimental**, and so is this package. Guide: [docs/guide/java.md](../../docs/guide/java.md).
Not on Maven Central: install it from a checkout (`mvn install` here), then depend on `mariner-fe:mariner-spring:0.1.0-SNAPSHOT`.
Spring Boot 4 (Jackson 3), Java 17+.

## Templates

With Thymeleaf on the classpath the auto-configuration adds the dialect:

```html
<th:block th:utext="${#mariner.island('cart', props, {fallback: '<p>Loading…</p>', id: 'cart'})}"></th:block>
<th:block th:utext="${#mariner.cargo('cart', cartCargo, cspNonce)}"></th:block>
```

`#mariner.island(name, props[, options])` writes `<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart"><p>Loading…</p></mariner-island>`:
`ssr` first (`ssr: false` for a client-only island), the props (any object Jackson writes as a JSON object) in the
attribute, HTML-escaped (U+2028 and U+2029 as JSON escapes), the fallback as given (HTML); the options `fallback`, `id`,
`src`, `loading`, `timeout`, `ssr`, `attributes`. `#mariner.cargo(app, data[, nonce])` writes the app's cargo for this
page view as `<script type="application/json" data-mariner="cargo" data-app="cart">`, `<` as `\u003c`. Write both with
`th:utext` (they escape). From Java: `IslandTag.island(…)` and `IslandTag.cargo(…)`.

## The filter

The auto-configuration registers `MarinerFilter` in a servlet web app. It holds a `200` HTML response that is neither
streamed (asynchronous) nor a file (`Accept-Ranges`) until the chain returns. When the page holds `<mariner-island`, it
pipes it through the page endpoint: the page's bytes as the call's body (in UTF-8: a page in another charset is
converted), the request's URL (`Mariner-Url`), the forwarded headers as they are, the page's `Cache-Control`,
`Content-Security-Policy` and `Vary` (`Mariner-Page-*`), the page base (`Mariner-Base`) and the stream mode
(`Mariner-Stream`) as headers. It copies the answer, the page itself, to the browser as it arrives: its `Cache-Control`,
its `Vary` names added to the page's, its cookies after the page's own, `X-Accel-Buffering`, its `Content-Length` when
buffered; streamed (`MARINER_STREAM`: `in-order`, `any-order`) each part flushed as it comes. A buffered answer is
copied as it arrives too, never read whole first; `MarinerPages.render` reads it whole for code that needs the bytes.
Any failure before the answer's first byte (no URL, the network, the timeout, a status other than `200`, an answer
that is not a page) sends the page as it was, every `<mariner-island ssr ` made `<mariner-island `, so those islands
mount in the browser, and logs one warning (`System.Logger` `mariner`). After it the answer is the page: one that
breaks off leaves it cut short, one warning logged, and the filter throws, so the servlet container aborts the
response (Tomcat closes the connection). With Mariner in front (`sail serve --proxy`: the request's `Mariner-Proxy`
header, or `MARINER_PROXY`) it calls nothing and adds `Mariner-Base` when one is configured.

### The JSON form

The pipe is the default. With `MARINER_PAGE_FORM=json` (`mariner.page.form=json`) the filter posts the page in the
endpoint's JSON form instead, as the package did before the pipe: `html`, the request's URL and forwarded headers, the
page's headers and the base in one `application/json` call, the answer's `html` sent whole (`Content-Length` set) with
its `cache-control`, `vary` names and `cookies` applied, and the `islands` with an `error` logged in one warning; the
same fallback when the call fails, its timeout the deadline for the whole answer. It suits a backend that wants each
island's result as data (`islands`, `rendered`) or calls passing an intermediary that refuses HTML request bodies. It
is buffered only: a streamed `MARINER_STREAM` is logged once at start-up and ignored. Any other value than `pipe` or
`json` is the pipe, with one warning. `MarinerPages.pipe` and `render` take the form from the config;
`PageClient.post(payload)` makes the JSON call alone (`PageAnswer`). The contract:
[the page endpoint](../../docs/api/server.md#the-page-endpoint).

## Configuration

| Environment              | Property                  | Default                                                      |
| ------------------------ | ------------------------- | ------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `mariner.render.url`      | none: nothing rendered, the islands mount in the browser     |
| `MARINER_RENDER_SECRET`  | `mariner.render.secret`   | none (`Authorization: Bearer …` when set)                    |
| `MARINER_RENDER_TIMEOUT` | `mariner.render.timeout`  | `1.5` seconds                                                |
| `MARINER_BASE`           | `mariner.base`            | none: the page base of the apps' routes                      |
| `MARINER_STREAM`         | `mariner.stream`          | buffered; `in-order`, or `any-order` (`true`): streamed      |
| `MARINER_PAGE_FORM`      | `mariner.page.form`       | `pipe`; `json`: the JSON form, buffered only                 |
| `MARINER_PROXY`          | `mariner.proxy`           | `false`: Mariner in front for every request                  |
|                          | `mariner.forward-headers` | `cookie`, `mariner-release`, `accept-language`, `user-agent` |
|                          | `mariner.forward-cookies` | none: every cookie of the `Cookie` header                    |

The timeout is the deadline for the answer's first byte (the JSON form: the whole answer). `MARINER_RENDER_URL` is the
render endpoint (`http://localhost:3000/mariner/_mariner/render`); the page endpoint is its sibling, `…/_mariner/page`.
The call sends the visitor's `User-Agent` when it is forwarded, else an empty one (the JDK's client would add its own).
A `MarinerPages` bean of your own replaces the one the auto-configuration makes.

## Tests

```bash
mvn test
```

The unit tests run against `integrations/fixtures/page-endpoint.mjs` (Node). `IntegrationTest` runs against a real
endpoint when `MARINER_RENDER_URL` is set (`MARINER_TEST_APP`, default `tides`), the pipe in each stream mode and the
JSON form.
