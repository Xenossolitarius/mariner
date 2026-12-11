# mariner-fe for Python

Mariner islands in Python pages (FastAPI, Flask, Django): Jinja2 helpers that write the island tags and an app's
cargo script, and an ASGI and a WSGI middleware that send each page holding islands to Mariner's page endpoint
(`POST /{rootBase}/_mariner/page`), which renders its `ssr` islands on the server.

Server rendering is **experimental**, and so is this package. Guide: [docs/guide/python.md](../../docs/guide/python.md).
Not on PyPI: install it from a checkout.

```bash
pip install ./integrations/python        # Jinja2 too: pip install './integrations/python[jinja]'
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

On a `200` HTML response that is neither streamed nor a file (`Accept-Ranges`) and holds `<mariner-island`, it posts the page (with the
request's URL and forwarded headers, the page's `Cache-Control`, `Content-Security-Policy` and `Vary`, the page base)
to the page endpoint within the timeout, and sends the answer: its HTML (the `Content-Length` updated), its
`Cache-Control`, its `Vary` names added to the page's, its cookies after the page's own. Any failure (no URL, the
network, the timeout, a status other than `200`, an answer that is not one) sends the page as it was, every
`<mariner-island ssr ` made `<mariner-island `, so those islands mount in the browser, and logs one warning
(logger `mariner_fe`). With Mariner in front (`sail serve --proxy`: the request's `Mariner-Proxy` header, or
`MARINER_PROXY`) it calls nothing and adds `Mariner-Base` when one is configured.

## Configuration

| Environment              | `MarinerConfig`   | Default                                                      |
| ------------------------ | ----------------- | ------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `url`             | none: nothing rendered, the islands mount in the browser     |
| `MARINER_RENDER_SECRET`  | `secret`          | none (`Authorization: Bearer …` when set)                    |
| `MARINER_RENDER_TIMEOUT` | `timeout`         | `1.5` seconds                                                |
| `MARINER_BASE`           | `base`            | none: the page base of the apps' routes                      |
| `MARINER_PROXY`          | `proxy`           | off: Mariner in front for every request                      |
|                          | `forward_headers` | `cookie`, `mariner-release`, `accept-language`, `user-agent` |
|                          | `forward_cookies` | `None`: every cookie of the `Cookie` header                  |

`MARINER_RENDER_URL` is the render endpoint (`http://localhost:3000/mariner/_mariner/render`); the page endpoint is
its sibling, `…/_mariner/page`. `MarinerASGIMiddleware(app, MarinerConfig.from_env(forward_cookies=("mariner_seed",
"mariner_release")))` changes the rest.

## Tests

```bash
python3 -m venv .venv && .venv/bin/pip install -e '.[test]'
.venv/bin/python -m pytest
```

The unit tests run against `integrations/fixtures/page-endpoint.mjs` (Node). `tests/test_integration.py` runs against a
real endpoint when `MARINER_RENDER_URL` is set (`MARINER_TEST_APP`, default `tides`).
