# Python

::: warning Experimental
The Python package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Python 3.14 (FastAPI 0.166, Flask 3.1, Django 6.1, Jinja2 3.1) and declares Python 3.10 and later.
:::

`mariner-fe` (imported as `mariner_fe`) puts server-rendered Mariner islands in Python pages: FastAPI, Flask, Django, any ASGI or WSGI app. Jinja2 helpers write the islands, and a middleware pipes each finished page through Mariner's page endpoint in one call (or posts it in the endpoint's [JSON form](#the-json-form)). The page then goes out, as Mariner answers it, with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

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

- Python 3.10 or later. The WSGI middleware uses the standard library only (`http.client` for the call, on a connection kept for the next page view); the ASGI middleware takes aiohttp, the `asgi` extra, to wait for Mariner's answer on the event loop ([FastAPI and Starlette](#fastapi-and-starlette)); the template helpers need Jinja2.
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), served by `sail serve --render` (or `createMarinerHandler({ render })`, the Nitro module with `render`), with `SAIL_RENDER_SECRET` set. Your app calls it from the server, so it can be on an internal address. `--render-origin` is the origin the browser loads the build from.
- The island runtime on the page (`mariner-island.js` from the build, [Islands](./islands)).

## Install

The package lives in the Mariner repository, in `integrations/python/`, and is not on PyPI yet. Until it is, install it from a checkout:

```bash
pip install '../mariner/integrations/python[jinja,asgi]'   # FastAPI, Starlette, Django under ASGI
pip install '../mariner/integrations/python[jinja]'        # Flask, Django under WSGI
```

Without `jinja` you get the middleware only. `asgi` adds aiohttp (3.13 or later) for the ASGI middleware; a WSGI app does not need it.

## Configuration

`MarinerConfig.from_env()` reads the environment; the middlewares do it when given no config.

| Environment                    | `MarinerConfig`    | Default                                                                                        |
| ------------------------------ | ------------------ | ---------------------------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `url`              | none: nothing rendered, the islands mount in the browser                                       |
| `MARINER_RENDER_SECRET`        | `secret`           | none (`Authorization: Bearer …` when set)                                                      |
| `MARINER_RENDER_TIMEOUT`       | `timeout`          | `1.5` seconds, until the answer's first byte (the JSON form: the whole answer)                 |
| `MARINER_BASE`                 | `base`             | none: the page base of the apps' routes                                                        |
| `MARINER_STREAM`               | `stream`           | buffered; `in-order` or `any-order` (`true`): [streamed](#streamed-pages)                      |
| `MARINER_PAGE_FORM`            | `form`             | `pipe`; `json`: [the JSON form](#the-json-form), buffered only (other values: the pipe)        |
| `MARINER_PROXY`                | `proxy`            | off (`1`, `true`, `on`, `yes`): Mariner in front for every request                             |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects` | off; `true`: [an island's redirect](#an-island-s-redirect) is the page's                       |
| `MARINER_RENDER_SOCKET`        | `socket`           | none: TCP to the URL's host and port; else [a Unix socket](#over-a-unix-socket)                |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer`    | `128k`: [the socket's buffers](#over-a-unix-socket), never lowered; `0` or `off`: the system's |
|                                | `forward_headers`  | `cookie`, `mariner-release`, `accept-language`, `user-agent`                                   |
|                                | `forward_cookies`  | `None`: every cookie of the `Cookie` header                                                    |

`MARINER_RENDER_URL` is the render endpoint, `https://mariner.internal/cdn/_mariner/render`; the package calls its sibling, the page endpoint `…/_mariner/page`. `MarinerConfig.from_env(forward_cookies=("mariner_seed", "mariner_release"))` overrides what the environment says.

### Over a Unix socket

With Mariner on the same machine (the same VM, or one Kubernetes pod with the socket in a volume both containers mount), the calls can go over a Unix domain socket instead of TCP: start Mariner with `sail serve --render --socket /run/mariner/mariner.sock` and set the path ([Over a Unix socket](./server-rendering#over-a-unix-socket)).

```bash
MARINER_RENDER_URL=http://localhost/cdn/_mariner/render
MARINER_RENDER_SOCKET=/run/mariner/mariner.sock
```

Every call, in either form and every stream mode, from the WSGI middleware and the ASGI one (its `asgi` extra: aiohttp's `UnixConnector`), connects to that file instead of the URL's host and port, on kept connections of its own. The URL keeps its path, and its host is only the `Host` header. The calls are plain HTTP over the socket, an `https` URL's too, and no proxy from the environment or the system applies to them. A socket that is not there or that refuses is a failed call, as a closed port is. Not on Windows. The app's user needs write permission on the socket file (`660` by default: `sail serve`'s group).

Each new connection to the socket gets 128 KiB buffers (`SO_RCVBUF` and `SO_SNDBUF`), set before its first byte. macOS gives a Unix socket 8 KiB, against TCP's 128 KiB, so a large page would cross it in many small reads. A buffer the system makes larger (Linux: about 208 KiB) is never lowered. `MARINER_RENDER_SOCKET_BUFFER` (`socket_buffer`) sets the size: bytes, or with `k` or `m` (`256k`), at least 1024. `0` or `off` leaves the system's buffers alone. Any other value is the default, with a warning. TCP connections are not touched.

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

The ASGI middleware holds a `200` HTML response whose body comes in one message (`HTMLResponse`, `TemplateResponse`), pipes it through the page endpoint, and sends the answer as it arrives, one body message per part. A `StreamingResponse` (its first body message says more is coming), a `FileResponse` (`Accept-Ranges`) and a file sent with `http.response.pathsend` go out as they are. With the `asgi` extra the call and each read of the answer are awaited on the event loop, through aiohttp, on connections kept for the next page view: one pool per event loop (each uvicorn worker has its own), closed with the loop, through the environment's or the system's proxy when one applies, as on the WSGI path. The timeout bounds the call until the answer's first part (the JSON form: the whole call).

Without the extra the middleware works all the same: it logs `Mariner: aiohttp is not installed (…); the ASGI middleware calls the page endpoint in worker threads. pip install 'mariner-fe[asgi]'` once, when it is made, and makes the call and each wait for the answer in a worker thread (`asyncio.to_thread`), as the package did before the extra. That costs your process more CPU per page view: on the bench's pages, with the extra, Python's CPU per streamed page view was 28–40% lower and its instructions per view 19–48% fewer on every page and mode; the extra adds about 10 MB to each process. A `MarinerPages(config, client=…)` given a client of your own runs it in threads too.

## Flask

```python
from flask import Flask
from mariner_fe import MarinerWSGIMiddleware
from mariner_fe.jinja import install

app = Flask(__name__)
install(app.jinja_env)
app.wsgi_app = MarinerWSGIMiddleware(app.wsgi_app)
```

The WSGI middleware renders a page whose body is complete when the app returns it: a list (what `render_template` gives), or a response with a `Content-Length`, and returns the answer to the server as an iterable of its parts, each as it arrives. A generator without a length (`stream_with_context`, `stream_template`) is a streamed response and goes out as it is, as does `send_file` (a file wrapper, `Accept-Ranges`). On the WSGI path the timeout is `http.client`'s until the answer's headers: it bounds the connection and each wait for bytes (the JSON form: the body's too, not the whole call).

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

Both middlewares look at each response the app makes. A `200` HTML response (`text/html`, or no type) to a request that is not `HEAD`, not compressed, not an attachment and not a file is held. When the page holds `<mariner-island`, the middleware posts it as it is to the page endpoint ([the pipe](#the-page-endpoint)) and sends what the endpoint answers, as it arrives:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`, its `Content-Length` set when Mariner sends one (a buffered page);
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own;
- `X-Accel-Buffering: no` on a streamed page.

`MarinerPages(config).pipe(body, headers, url=…, request_headers=…)` (`pipe_async` in a coroutine) does the same for a server that holds its pages another way: a `PipedPage` with the `headers` to send and its parts to iterate (`parts_async`); `render` (`render_async`) gives the page's bytes and headers, the answer read whole.

### Streamed pages

With `MARINER_STREAM=in-order` (`MarinerConfig(stream="in-order")`) the page comes back streamed top to bottom, each island in its place once its app's HTML is ready (what follows a slow island waits for it), visible without JavaScript. With `MARINER_STREAM=any-order` (or `true`) each island comes with its fallback at once and the apps' HTML at the end of the body as each render finishes, which the island runtime swaps in. Both send each app's stylesheet and module early, and the middleware hands each part to the server as it comes (an ASGI body message, a WSGI iterable's next part). A streamed page goes out `no-store, private` with `X-Accel-Buffering: no`, and the canary seed cookie is set for every visitor without one. Keep compression outside the middleware and no buffering proxy in front (nginx honours `X-Accel-Buffering`); WSGI servers that buffer an iterable whole before sending it undo the streaming. The app's page is still held whole before the call: what streams is Mariner's answer. The [JSON form](#the-json-form) is buffered only: with it, a streamed `MARINER_STREAM` is logged once and ignored.

Mariner sends a streamed page's first part before any island renders, so its first byte leaves early (on the bench's heavy page after 0.7–0.9 ms instead of about 30 ms, on the light page 31–38% sooner), with Mariner's CPU and the page's total time unchanged. The cost is your app's: that first part arrives on its own, and the middleware reads, writes and flushes it apart from the rest (the Go package measured +0.13–0.16 ms of CPU per streamed light page, +40–48%, and +6–7% on the heavy page; the other packages pay in their own measure). Buffered, the default, is unchanged and costs your app least: the streamed modes trade its CPU for an early first byte. With the `asgi` extra this package's streamed heavy page cost Python 0.64–0.71 ms per view on the bench, less than a buffered page in worker threads (0.70–0.93 ms), and 16% more than a buffered page with the extra, within the measure's noise (its instructions 30% more: each part is a read and a body message).

The middleware must see the page uncompressed: a compressed page goes out as it is. With FastAPI and Starlette, add `GZipMiddleware` after `MarinerASGIMiddleware` (the last one added is the outermost); Django's `GZipMiddleware` runs inside the application the Mariner middleware wraps, so leave compression to the server in front (nginx, a CDN).

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`MarinerConfig.base`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

### An island's redirect

An app may go elsewhere while it renders on the server: a loader's `redirect()`, a guard that sends a visitor without a session to `/login`. By default the page goes out with that island left to the browser, where its app navigates. With `MARINER_ISLAND_REDIRECTS=true` (`MarinerConfig.island_redirects`) the page itself is the redirect: a `302` to where the island went, with `Cache-Control: no-store`, the page's cookies and the answer's, and no body. The first island of the page that redirected decides; a redirect to the page's own URL is none. A [streamed page](#streamed-pages) has sent its status before its islands render, so it goes out as by default. With [Mariner in front](#proxy-mode) the middleware passes the setting on as the response header `Mariner-Island-Redirects: 1`, which a view can set for its own page (`1` or `0`). For code that calls `pipe` itself, the `PipedPage`'s `status` is `302` and its `headers` are the redirect's; `render` has no status to give, so it gives the page.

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

A missing or wrong `MARINER_RENDER_URL`, a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not a page (the JSON form: not JSON of the right shape): the page goes out with its content as it was, and one warning is logged (logger `mariner_fe`). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the helper's exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser (the answer's `Mariner-Island-Errors`, the JSON form's `islands` with an `error`; on a streamed page Mariner logs them).

The timeout is the deadline for the answer's first byte: connecting, sending the page and Mariner's render (a buffered page) or its first part (a streamed one). Once the answer started, it is the page: it is not bounded by the timeout (Mariner's own `--render-timeout` bounds the renders), and an answer that breaks off (Mariner gone mid-page) leaves the page cut short, one warning logged, and a `PageEndpointError` raised from the body the middleware gave the server, which then drops the connection, so the browser and any cache see the response incomplete. `render` gives the page as far as it came.

A page in a charset other than UTF-8 goes to Mariner in UTF-8 and comes back in its own charset, the characters it lacks as character references; a charset Python does not know is a failure, its islands left to the browser.

## CSP nonce

When the page has a `Content-Security-Policy` header with a nonce, the call sends the header, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries the nonce. Mariner's own scripts read it from the page as described in [Content Security Policy](./csp). Give `mariner_cargo()` the same nonce.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)). A cache inside the application (Django's cache middleware) keeps the page as the template made it, and the Mariner middleware renders that copy on each request.

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://app.internal --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the package renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the middleware makes no call, the page keeps its `ssr` islands as the template wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`), and `Mariner-Island-Redirects: 1` with `MARINER_ISLAND_REDIRECTS`, unless it has them. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint.

## In development

`sail dev` answers the page endpoint too ([The endpoint in `sail dev`](./server-rendering#the-endpoint-in-sail-dev)): point the package at it, and your pages render the apps from their sources.

```bash
export MARINER_RENDER_URL=http://localhost:3000/cdn/_mariner/render
export MARINER_RENDER_TIMEOUT=6   # sail dev takes up to 5 seconds, an app's first render the longest
```

In the layout, load `sail dev`'s `importmap.js` before the island runtime ([the dev import map](./dev-server#the-dev-import-map)). In `sail dev` each island's `src` is the app's dev `navigator.js`, the answer is always `no-store`, and no secret is checked.

## The page endpoint

The package is a helper and one call, the same in every language; this is the call, the page endpoint's pipe ([in the Server API](/api/server#the-pipe)), with the endpoint's [JSON form](#the-json-form) beside it.

`POST /{rootBase}/_mariner/page`, answered where the render endpoint is (`sail serve --render`, `createMarinerHandler({ render })`, the Nitro module with `render`, `sail dev`), with its checks: `404` when off, `405`, `401` without the secret (`Authorization: Bearer …`), `413` past 8 MiB, `400` for a bad header, errors as `{ "error": "…" }`. The body is the page as the app made it (in UTF-8); the rest goes in the call's headers:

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

`Mariner-Url` is the visitor's URL, the forwarded headers go as they are, `Mariner-Page-*` are the page's own response headers the answer depends on, `Mariner-Base` the page base, `Mariner-Stream` the stream mode (none: buffered). Mariner renders every `ssr` island (not `stream`, not `data-mariner-rendered`) with the request, the base and the nonce, the page's cargo scripts as the call's cargo, and answers the page:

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

The package passes the body on as it arrives, sets `Cache-Control`, merges `Vary`, appends each `Set-Cookie`, passes `X-Accel-Buffering`, and logs `Mariner-Island-Errors`. A buffered answer whose island redirected names where in `Mariner-Island-Redirect`, for the page's own [redirect](#an-island-s-redirect). A page with nothing to render here comes back as it was, without `Cache-Control` or `Vary`. `mariner_fe.PageClient(config).pipe(PageCall(…))` makes the call alone and gives the answer (a `PipedAnswer`) with its body unread.

### The JSON form

The endpoint takes the page in JSON too, the form the package spoke before the pipe, and the package still speaks it: `MARINER_PAGE_FORM=json` (`MarinerConfig(form="json")`). The pipe is the default (`pipe`, and any other value, with a warning). The pipe costs your app less (no JSON to build or read on either side) and streams; the JSON form fits when you want each island's result as data rather than a header to parse (`islands` with `error` and `cached`, `rendered`), or when the calls pass an intermediary (a WAF, a proxy) that refuses HTML request bodies.

It is buffered only: with `MARINER_STREAM` set to `in-order` or `any-order`, the middleware logs `Mariner: the JSON form is buffered only; MARINER_STREAM=in-order is ignored` once, when it is made, and sends each page whole. Its timeout is the deadline for the whole answer: the whole call on the ASGI path, `http.client`'s connection and each wait for bytes, the body's too, on the WSGI path. Everything else is the pipe's: the same pages held, the same failures and fallback, the same headers applied.

The call is `Content-Type: application/json` with the page in `html`, the visitor's request (header names lower case), the page's own headers the answer depends on and the base ([in the Server API](/api/server#the-page-endpoint)):

```json
{
  "html": "<!doctype html>…",
  "request": { "url": "https://shop.example/product/1", "headers": { "cookie": "…", "accept-language": "hr" } },
  "headers": { "cache-control": "private, max-age=60", "content-security-policy": "…", "vary": "Accept-Encoding" },
  "base": "/shop"
}
```

```json
{
  "html": "<!doctype html>… (the islands rendered, the head part in) …",
  "headers": { "cache-control": "no-store, private", "vary": "Cookie" },
  "cookies": ["mariner_seed=…; Path=/; SameSite=Lax; HttpOnly"],
  "islands": [{ "app": "cart", "id": "cart", "error": "…" }],
  "rendered": true
}
```

The package sends `html` (in the page's charset, the characters it lacks as character references), sets `cache-control`, adds `vary`'s names, appends `cookies`, and logs the `islands` with an `error` in one warning. `redirect`, when an island redirected, is where to. `rendered: false`: nothing to render here, `html` is the page as sent. `mariner_fe.PageClient(config).post(payload)` makes the call alone and gives a `PageAnswer`.

## Testing your app

Leave `MARINER_RENDER_URL` unset in tests: the middleware then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- The page waits for the app: a streamed response is not rendered, and the page goes to Mariner whole (what streams is the answer); [Mariner in front](./proxy) streams the site's page as it comes.
- Islands do not nest: an island's content is its fallback or its HTML.
- A redirect while an app renders does not redirect the page unless you ask for it ([An island's redirect](#an-island-s-redirect)), and never a streamed one: the island is left to the browser.
- Django's own template language has no helper yet ([Django](#django)).
- The package is not on PyPI yet ([Install](#install)).
