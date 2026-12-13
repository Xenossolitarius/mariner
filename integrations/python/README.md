# mariner-fe for Python

Mariner islands in Python pages (FastAPI, Flask, Django): Jinja2 helpers that write the island tags and an app's
cargo script, and an ASGI and a WSGI middleware that pipe each page holding islands through Mariner's page endpoint
(`POST /{rootBase}/_mariner/page` with `Content-Type: text/html`), which renders its `ssr` islands on the server and
answers the page itself; or post it in the endpoint's JSON form (`MARINER_PAGE_FORM=json`).

Server rendering is **experimental**, and so is this package. Guide: [docs/guide/python.md](../../docs/guide/python.md).
Not on PyPI: install it from a checkout.

```bash
pip install './integrations/python[asgi]'   # ASGI (FastAPI, Starlette): aiohttp; Jinja2 too: '[jinja,asgi]'
pip install ./integrations/python           # WSGI only (Flask, Django): the standard library; Jinja2: '[jinja]'
```

## Templates

```python
from mariner_fe.jinja import install

install(templates.env)        # FastAPI: Jinja2Templates
install(app.jinja_env)        # Flask
# Django: TEMPLATES = [{"BACKEND": "django.template.backends.jinja2.Jinja2",
#                       "OPTIONS": {"environment": "mariner_fe.django.environment"}}]
```

```jinja
{{ mariner_island('cart', {'count': 2}, fallback='<p>Loading…</p>', id='cart') }}
{{ mariner_cargo('cart', cart_cargo, nonce=csp_nonce) }}
```

`mariner_island(name, props=None, *, fallback='', id=None, loading=None, timeout=None, src=None, ssr=True,
attributes=None)` writes `<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart"><p>Loading…</p></mariner-island>`:
`ssr` first (`ssr=False` for a client-only island), the props JSON in the attribute, HTML-escaped (U+2028 and U+2029 as
JSON escapes), the fallback as given (HTML). `mariner_cargo(app, data, nonce=None)` writes the app's cargo for this
page view as `<script type="application/json" data-mariner="cargo" data-app="cart">`, with `<` as `\u003c`.
`island_html()` and `cargo_html()` are the same as plain strings.

## The middleware

```python
from mariner_fe import MarinerASGIMiddleware, MarinerWSGIMiddleware

app.add_middleware(MarinerASGIMiddleware)                 # FastAPI, Starlette
app.wsgi_app = MarinerWSGIMiddleware(app.wsgi_app)        # Flask
application = MarinerWSGIMiddleware(get_wsgi_application())  # Django (or MarinerASGIMiddleware(get_asgi_application()))
```

On a `200` HTML response that is neither streamed nor a file (`Accept-Ranges`) and holds `<mariner-island`, it posts the
page's bytes (in UTF-8) as the body, with the request's URL and forwarded headers, the page's `Cache-Control`,
`Content-Security-Policy` and `Vary` (as `Mariner-Page-*`), the page base and the stream mode as headers, and sends the
answer as it arrives: the page itself (its `Content-Length` when Mariner sends one), its `Cache-Control`, its `Vary`
names added to the page's, its cookies after the page's own, `X-Accel-Buffering`; the islands left to the browser
(`Mariner-Island-Errors`) one warning. With `MARINER_ISLAND_REDIRECTS` a buffered page whose island redirected while it
rendered goes out as a `302` to where the island went (`Cache-Control: no-store`, the page's cookies and the answer's, no
body) in place of the page. With `MARINER_STREAM` (`in-order`, `any-order`) Mariner streams the page and each part goes
to the server as it comes (an ASGI body message, a WSGI iterable's part). The timeout is the deadline for the
answer's first byte. Any failure before it (no URL, the network, the timeout, a status other than `200`, an answer
that is not a page) sends the page as it was, every `<mariner-island ssr ` made `<mariner-island `, so those islands
mount in the browser, and logs one warning (logger `mariner_fe`); an answer that breaks off after it leaves the page cut
short, one warning, and the response aborted (the body raises). With Mariner in front (`sail serve --proxy`: the
request's `Mariner-Proxy` header, or `MARINER_PROXY`) it calls nothing and adds `Mariner-Base` when one is configured,
and `Mariner-Island-Redirects: 1` with `MARINER_ISLAND_REDIRECTS`.

The WSGI middleware calls with `http.client` (the standard library). The ASGI middleware awaits the call and each part
of the answer on the event loop through aiohttp, the `asgi` extra (`aiohttp>=3.13`; one pool of kept connections per
event loop, closed with it; the environment's or the system's proxy honoured as on the WSGI path). Without the extra it
logs one warning when it is made (`Mariner: aiohttp is not installed …`) and makes the call and each wait for the
answer in a worker thread (the WSGI path's client, `asyncio.to_thread`), as before the extra: it works, at more CPU
per page view.

The pipe is the default. `MARINER_PAGE_FORM=json` (`MarinerConfig(form="json")`) posts the page in the endpoint's JSON
form instead, as the package did before the pipe: `Content-Type: application/json`, the page in `html`, the request, the
page's headers and the base in the JSON; the answer's `html` sent whole with its `headers` and `cookies` applied, the
`islands` with an `error` one warning, the same fallback on any failure (an answer that is not JSON of the right shape
too), the timeout the deadline for the whole answer. It fits a backend that wants each island's result as data
(`islands` with `error` and `cached`, `rendered`; `PageClient.post` gives a `PageAnswer`) or whose calls pass an
intermediary (a WAF, a proxy) refusing HTML request bodies. It is buffered only: a streamed `MARINER_STREAM` is logged
once (`Mariner: the JSON form is buffered only; MARINER_STREAM=in-order is ignored`) and ignored. Any other value of
`MARINER_PAGE_FORM` is the pipe, with a warning. The contract: `docs/api/server/endpoints.md`, "The page endpoint".

## Configuration

| Environment                    | `MarinerConfig`    | Default                                                                        |
| ------------------------------ | ------------------ | ------------------------------------------------------------------------------ |
| `MARINER_RENDER_URL`           | `url`              | none: nothing rendered, the islands mount in the browser                       |
| `MARINER_RENDER_SECRET`        | `secret`           | none (`Authorization: Bearer …` when set)                                      |
| `MARINER_RENDER_TIMEOUT`       | `timeout`          | `1.5` seconds, until the answer's first byte (the JSON form: the whole answer) |
| `MARINER_RENDER_SOCKET`        | `socket`           | none: TCP to the URL's host and port                                           |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer`    | `128k`: the socket's buffers, never lowered; `0` or `off`: the system's        |
| `MARINER_BASE`                 | `base`             | none: the page base of the apps' routes                                        |
| `MARINER_STREAM`               | `stream`           | buffered; `in-order`, or `any-order` (`true`): streamed                        |
| `MARINER_PAGE_FORM`            | `form`             | `pipe`; `json`: the JSON form, buffered only                                   |
| `MARINER_PROXY`                | `proxy`            | off: Mariner in front for every request                                        |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects` | off: an island's redirect left to its app in the browser                       |
|                                | `forward_headers`  | `cookie`, `mariner-release`, `accept-language`, `user-agent`                   |
|                                | `forward_cookies`  | `None`: every cookie of the `Cookie` header                                    |

`MARINER_RENDER_URL` is the render endpoint (`http://localhost:3000/mariner/_mariner/render`); the page endpoint is
its sibling, `…/_mariner/page`. `MarinerASGIMiddleware(app, MarinerConfig.from_env(forward_cookies=("mariner_seed",
"mariner_release")))` changes the rest.

With Mariner on the same host (a VM, or one Kubernetes pod with the socket in a shared `emptyDir`),
`MARINER_RENDER_SOCKET` (`socket`) is the path of the Unix domain socket it listens on
(`sail serve --render --socket /run/mariner/mariner.sock`): every call, in either form, connects to that file instead
of the URL's host and port, on kept connections of its own. The URL keeps its host and path
(`http://localhost/mariner/_mariner/render`): its host (and port, when it has one) is only the call's `Host` header.
The calls are plain HTTP over the socket, an `https` URL's too, and no proxy from the environment or the system applies
to them. A socket that is not there or refuses is a failed call, as a closed port is. Not on Windows.

Each new connection to the socket gets 128 KiB buffers (`SO_RCVBUF`, `SO_SNDBUF`): before it connects on the WSGI path,
right after on aiohttp's (before the first byte), nothing per request. macOS gives a Unix socket 8 KiB against TCP's
128 KiB, so a large page would cross it in many small reads; a larger buffer the system gives (Linux: about 208 KiB) is
never lowered. `MARINER_RENDER_SOCKET_BUFFER` (`socket_buffer`) sets the size: bytes, or with `k` or `m` (`256k`;
`kb`, `kib`, `mb`, `mib` too), at least 1024; `0` or `off` (`none`, `false`, `no`) leaves the system's alone; anything
else is the default, with a warning. A buffer that cannot be raised leaves the connection as it is (one warning per
process). TCP connections are not touched.

## Tests

```bash
python3 -m venv .venv && .venv/bin/pip install -e '.[test,asgi]'
.venv/bin/python -m pytest
```

The unit tests run against `integrations/fixtures/page-endpoint.mjs` (Node), on a port and on a Unix domain socket (in
a temp dir: a `TMPDIR` short enough for a socket path). Installed with `.[test]` alone they test the ASGI path in
worker threads (the extra's own tests skipped); CI runs them both ways. `tests/test_integration.py` runs against a real
endpoint when `MARINER_RENDER_URL` is set (`MARINER_TEST_APP`, default `tides`; over a socket with
`MARINER_RENDER_SOCKET`).
