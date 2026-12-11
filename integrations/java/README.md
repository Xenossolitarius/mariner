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

The auto-configuration registers `MarinerFilter` in a servlet web app. On a `200` HTML response that is neither
streamed (asynchronous) nor a file (`Accept-Ranges`) and holds `<mariner-island`, it posts the page (with the request's
URL and forwarded headers, the page's `Cache-Control`, `Content-Security-Policy` and `Vary`, the page base) to the page
endpoint within the timeout, and sends the answer: its HTML (`Content-Length` set), its `Cache-Control`, its `Vary` names
added to the page's, its cookies after the page's own. Any failure (no URL, the network, the timeout, a status other
than `200`, an answer that is not one) sends the page as it was, every `<mariner-island ssr ` made
`<mariner-island `, so those islands mount in the browser, and logs one warning (`System.Logger` `mariner`). With
Mariner in front (`sail serve --proxy`: the request's `Mariner-Proxy` header, or `MARINER_PROXY`) it calls nothing and
adds `Mariner-Base` when one is configured.

## Configuration

| Environment              | Property                  | Default                                                      |
| ------------------------ | ------------------------- | ------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `mariner.render.url`      | none: nothing rendered, the islands mount in the browser     |
| `MARINER_RENDER_SECRET`  | `mariner.render.secret`   | none (`Authorization: Bearer …` when set)                    |
| `MARINER_RENDER_TIMEOUT` | `mariner.render.timeout`  | `1.5` seconds                                                |
| `MARINER_BASE`           | `mariner.base`            | none: the page base of the apps' routes                      |
| `MARINER_PROXY`          | `mariner.proxy`           | `false`: Mariner in front for every request                  |
|                          | `mariner.forward-headers` | `cookie`, `mariner-release`, `accept-language`, `user-agent` |
|                          | `mariner.forward-cookies` | none: every cookie of the `Cookie` header                    |

`MARINER_RENDER_URL` is the render endpoint (`http://localhost:3000/mariner/_mariner/render`); the page endpoint is its
sibling, `…/_mariner/page`. A `MarinerPages` bean of your own replaces the one the auto-configuration makes.

## Tests

```bash
mvn test
```

The unit tests run against `integrations/fixtures/page-endpoint.mjs` (Node). `IntegrationTest` runs against a real
endpoint when `MARINER_RENDER_URL` is set (`MARINER_TEST_APP`, default `tides`).
