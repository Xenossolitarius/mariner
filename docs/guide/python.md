# Python

::: warning Experimental
The Python package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Python 3.14 (FastAPI 0.166, Flask 3.1, Django 6.1, Jinja2 3.1) and declares Python 3.10 and later.
:::

`mariner-fe` (imported as `mariner_fe`) puts server-rendered Mariner islands in Python pages: FastAPI, Flask, Django, any ASGI or WSGI app. Jinja2 helpers write the islands, and a middleware sends each finished page to Mariner's page endpoint in one call. The page then goes out with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

```jinja
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  {{ mariner_island('catalog', {'category': category}, fallback='<p>Loading…</p>', id='catalog-1') }}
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

- Python 3.10 or later. The package uses the standard library only (`http.client` for the call, on a connection kept for the next page view); the template helpers need Jinja2.
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), served by `sail serve --render` (or `createMarinerHandler({ render })`, the Nitro module with `render`), with `SAIL_RENDER_SECRET` set. Your app calls it from the server, so it can be on an internal address. `--render-origin` is the origin the browser loads the build from.
- The island runtime on the page (`mariner-island.js` from the build, [Islands](./islands)).

## Install

The package lives in the Mariner repository, in `integrations/python/`, and is not on PyPI yet. Until it is, install it from a checkout:

```bash
pip install '../mariner/integrations/python[jinja]'   # without [jinja]: the middleware only
```

## Configuration

`MarinerConfig.from_env()` reads the environment; the middlewares do it when given no config.

| Environment              | `MarinerConfig`   | Default                                                            |
| ------------------------ | ----------------- | ------------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `url`             | none: nothing rendered, the islands mount in the browser           |
| `MARINER_RENDER_SECRET`  | `secret`          | none (`Authorization: Bearer …` when set)                          |
| `MARINER_RENDER_TIMEOUT` | `timeout`         | `1.5` seconds                                                      |
| `MARINER_BASE`           | `base`            | none: the page base of the apps' routes                            |
| `MARINER_PROXY`          | `proxy`           | off (`1`, `true`, `on`, `yes`): Mariner in front for every request |
|                          | `forward_headers` | `cookie`, `mariner-release`, `accept-language`, `user-agent`       |
|                          | `forward_cookies` | `None`: every cookie of the `Cookie` header                        |

`MARINER_RENDER_URL` is the render endpoint, `https://mariner.internal/cdn/_mariner/render`; the package calls its sibling, the page endpoint `…/_mariner/page`. `MarinerConfig.from_env(forward_cookies=("mariner_seed", "mariner_release"))` overrides what the environment says.

## The template helpers

```python
from mariner_fe.jinja import install

install(templates.env)   # FastAPI: Jinja2Templates("templates")
install(app.jinja_env)   # Flask
```

```jinja
{{ mariner_cargo('cart', cart_cargo, nonce=csp_nonce) }}

{{ mariner_island('cart', cart, fallback='<p>Loading your cart…</p>', id='cart', loading='visible',
                  attributes={'class': 'wide'}) }}
{{ mariner_island('reviews', ssr=False) }}
```

`mariner_island(name, props=None, *, fallback='', id=None, loading=None, timeout=None, src=None, ssr=True, attributes=None)` writes the island's tag with `ssr` first, then `name`, `props`, `id`, `src`, `loading`, `timeout` and `attributes` (`True` writes the name alone, `False` and `None` nothing). The props are a mapping, written as JSON (non-ASCII as it is), HTML-escaped in the attribute with U+2028 and U+2029 as JSON escapes ([From a Server Template](./islands#from-a-server-template)). The fallback is HTML your template made, written as it is: escape what you put in it. `ssr=False` writes a client-only island. Both helpers return `Markup`, so autoescaping leaves them alone.

`mariner_cargo(app, data, nonce=None)` writes an app's [cargo from the backend](./server-rendering#cargo-from-the-backend) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. Mariner sends it to the app's render, and the browser's code reads the same script.

`mariner_fe.island_html()` and `mariner_fe.cargo_html()` return the same as plain strings, for other template engines.

## FastAPI and Starlette

```python
from fastapi import FastAPI
from fastapi.templating import Jinja2Templates
from mariner_fe import MarinerASGIMiddleware
from mariner_fe.jinja import install

app = FastAPI()
app.add_middleware(MarinerASGIMiddleware)
templates = Jinja2Templates("templates")
install(templates.env)
```

The ASGI middleware holds a `200` HTML response whose body comes in one message (`HTMLResponse`, `TemplateResponse`), renders it, and sends it. A `StreamingResponse` (its first body message says more is coming), a `FileResponse` (`Accept-Ranges`) and a file sent with `http.response.pathsend` go out as they are. The call runs in a thread, and the whole call is within the timeout.

## Flask

```python
from flask import Flask
from mariner_fe import MarinerWSGIMiddleware
from mariner_fe.jinja import install

app = Flask(__name__)
install(app.jinja_env)
app.wsgi_app = MarinerWSGIMiddleware(app.wsgi_app)
```

The WSGI middleware renders a page whose body is complete when the app returns it: a list (what `render_template` gives), or a response with a `Content-Length`. A generator without a length (`stream_with_context`, `stream_template`) is a streamed response and goes out as it is, as does `send_file` (a file wrapper, `Accept-Ranges`). On the WSGI path the timeout is `http.client`'s: it bounds the connection and each wait for bytes, not the whole call.

## Django

```python
# asgi.py
from django.core.asgi import get_asgi_application
from mariner_fe import MarinerASGIMiddleware

application = MarinerASGIMiddleware(get_asgi_application())

# wsgi.py
from django.core.wsgi import get_wsgi_application
from mariner_fe import MarinerWSGIMiddleware

application = MarinerWSGIMiddleware(get_wsgi_application())
```

A Django response is complete unless it is a `StreamingHttpResponse` (or a `FileResponse`, which goes out as it is). The helpers are for Django's Jinja2 backend:

```python
TEMPLATES = [
    {
        "BACKEND": "django.template.backends.jinja2.Jinja2",
        "DIRS": [BASE_DIR / "jinja2"],
        "OPTIONS": {"environment": "mariner_fe.django.environment"},
    },
]
```

Django's own template language has no helper yet: write the tag as the [Islands guide](./islands#from-a-server-template) shows, with `ssr` as its first attribute (`<mariner-island ssr name="cart" props="{{ props_json }}">`), and the middleware renders it all the same. `ssr` first is the form the failure path recognizes.

## The middleware

Both middlewares look at each response the app makes. A `200` HTML response (`text/html`, or no type) to a request that is not `HEAD`, not compressed, not an attachment and not a file is held. When the page holds `<mariner-island`, the middleware posts it to the page endpoint in one call, within the timeout, and sends what the endpoint answers:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`, its `Content-Length` set;
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own.

The middleware must see the page uncompressed: a compressed page goes out as it is. With FastAPI and Starlette, add `GZipMiddleware` after `MarinerASGIMiddleware` (the last one added is the outermost); Django's `GZipMiddleware` runs inside the application the Mariner middleware wraps, so leave compression to the server in front (nginx, a CDN).

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`MarinerConfig.base`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

## What is forwarded

Each call sends the page's full URL (from the scheme, the `Host` header and the path) and the request headers in `forward_headers`:

| Header            | Why                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `cookie`          | The canary seed (`mariner_seed`) and the override cookie (`mariner_release`) choose each app's release |
| `mariner-release` | An override by header (`sail serve --overrides`)                                                       |
| `accept-language` | What the apps' `render()` may render by (its `request` has these headers)                              |
| `user-agent`      | The same                                                                                               |

The `Cookie` header goes as the browser sent it, the session cookie included. To send only Mariner's, set `forward_cookies=("mariner_seed", "mariner_release")`. Never add `authorization`. The URL is read from the request as the server hands it over (the scheme, the `Host` header, the path), not from your framework's settings: behind a proxy, have the server take the scheme from it (Uvicorn's `--proxy-headers`), or wrap Werkzeug's `ProxyFix` outside the middleware.

## Failures

A missing or wrong `MARINER_RENDER_URL`, a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not JSON of the right shape: the page goes out with its content as it was, and one warning is logged (logger `mariner_fe`). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the helper's exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser.

## CSP nonce

When the page has a `Content-Security-Policy` header with a nonce, the call sends the header, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries the nonce. Mariner's own scripts read it from the page as described in [Content Security Policy](./csp). Give `mariner_cargo()` the same nonce.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)). A cache inside the application (Django's cache middleware) keeps the page as the template made it, and the Mariner middleware renders that copy on each request.

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://app.internal --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the package renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the middleware makes no call, the page keeps its `ssr` islands as the template wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`) unless it has one. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint.

## In development

`sail dev` answers the page endpoint too ([The endpoint in `sail dev`](./server-rendering#the-endpoint-in-sail-dev)): point the package at it, and your pages render the apps from their sources.

```bash
export MARINER_RENDER_URL=http://localhost:3000/cdn/_mariner/render
export MARINER_RENDER_TIMEOUT=6   # sail dev takes up to 5 seconds, an app's first render the longest
```

In the layout, load `sail dev`'s `importmap.js` before the island runtime ([the dev import map](./dev-server#the-dev-import-map)). In `sail dev` each island's `src` is the app's dev `navigator.js`, the answer is always `no-store`, and no secret is checked.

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

Leave `MARINER_RENDER_URL` unset in tests: the middleware then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- Buffered: the page waits for the call, and a streamed response is not rendered; [Mariner in front](./proxy) streams.
- Islands do not nest: an island's content is its fallback or its HTML.
- A redirect while an app renders does not redirect the page: the island is left to the browser.
- Django's own template language has no helper yet ([Django](#django)).
- The package is not on PyPI yet ([Install](#install)).
