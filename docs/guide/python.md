# Python

The `mariner-fe` package puts the apps you built with Mariner on the pages of your Python app, with their HTML already in the page. It works with FastAPI, Flask, Django, and any other ASGI or WSGI app.

A Jinja2 helper writes a tag where an app goes. A middleware sends each finished page to a Mariner server, which fills in the tags.

<Diagram label="Your template writes the tags with mariner_island. The middleware holds the finished page and sends it to a Mariner server, which renders the apps and sends the page back with their HTML in it.">
  <Flow>
    <Box title="Your template" note="mariner_island() writes the tag" />
    <Arrow label="the page" />
    <Box title="The middleware" note="holds the page" />
    <Arrow both label="apps’ HTML" />
    <Box kind="mariner" title="A Mariner server" note="renders the apps" />
  </Flow>
</Diagram>

The middleware and the helper, in your app:

::: code-group

```python [FastAPI]
from fastapi import FastAPI, Request
from fastapi.templating import Jinja2Templates
from mariner_fe import MarinerASGIMiddleware
from mariner_fe.jinja import install

app = FastAPI()
app.add_middleware(MarinerASGIMiddleware)
templates = Jinja2Templates("templates")
install(templates.env)  # mariner_island() in your templates

@app.get("/shop/{category}")
def shop(request: Request, category: str):
    return templates.TemplateResponse(request, "shop.html", {"category": category})
```

```python [Flask]
from flask import Flask, render_template
from mariner_fe import MarinerWSGIMiddleware
from mariner_fe.jinja import install

app = Flask(__name__)
install(app.jinja_env)  # mariner_island() in your templates
app.wsgi_app = MarinerWSGIMiddleware(app.wsgi_app)

@app.get("/shop/<category>")
def shop(category):
    return render_template("shop.html", category=category)
```

```python [Django]
# asgi.py
from django.core.asgi import get_asgi_application
from mariner_fe import MarinerASGIMiddleware

application = MarinerASGIMiddleware(get_asgi_application())

# wsgi.py
from django.core.wsgi import get_wsgi_application
from mariner_fe import MarinerWSGIMiddleware

application = MarinerWSGIMiddleware(get_wsgi_application())
```

:::

The tag, in a template:

```jinja
<!-- templates/shop.html -->
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  {{ mariner_island('catalog', {'category': category}, fallback='<p>Loading…</p>') }}
</body>
```

And where Mariner is, in the environment:

```bash
MARINER_RENDER_URL=https://mariner.internal/cdn/_mariner/render
MARINER_RENDER_SECRET=…
```

This page has what is particular to Python. [From Your Backend](./backends) explains how it works, what each setting does, and what happens when something fails.

::: warning Experimental
The Python package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Python 3.14 (FastAPI 0.166, Flask 3.1, Django 6.1, Jinja2 3.1) and declares Python 3.10 and later.
:::

## What You Need

- Python 3.10 or later.
- Jinja2 for the template helpers.
- aiohttp for ASGI apps (FastAPI, Starlette, Django under ASGI): the `asgi` extra installs it. WSGI apps (Flask, Django under WSGI) need nothing more.
- Apps built for the server, a Mariner server and the island runtime ([What You Need](./backends#what-you-need)).

## Install

The package lives in the Mariner repository, in `integrations/python/`, and is not on PyPI yet. Until it is, install it from a checkout:

```bash
pip install '../mariner/integrations/python[jinja,asgi]'   # FastAPI, Starlette, Django under ASGI
pip install '../mariner/integrations/python[jinja]'        # Flask, Django under WSGI
```

You import it as `mariner_fe`. Without `jinja` you get the middleware only. `asgi` adds aiohttp (3.13 or later) for the ASGI middleware.

## The Template Helpers

`install()` adds two functions to a Jinja2 environment: `templates.env` in FastAPI, `app.jinja_env` in Flask. For Django, see [below](#django).

```jinja
{{ mariner_island('cart', cart, fallback='<p>Loading your cart…</p>', id='cart', loading='visible',
                  attributes={'class': 'wide'}) }}
```

- **The second argument** is the app's props, a mapping.
- **`fallback`** shows until the app has its HTML, and again if it fails. It is HTML, written as it is: escape what you put in it.
- **`id`, `loading`** and the others are the [island's attributes](./islands#all-attributes).
- **`ssr=False`** leaves an app to the browser: `mariner_island('reviews', ssr=False)`.

`mariner_cargo` gives an app [its data](./backends#giving-an-app-its-data) for this page view:

```jinja
{{ mariner_cargo('cart', cart_cargo, nonce=csp_nonce) }}
```

## The Middleware

There is one for ASGI and one for WSGI. Both render the pages your app sends whole, and leave the rest alone.

### FastAPI and Starlette

The middleware renders a page whose body comes in one message (`HTMLResponse`, `TemplateResponse`). A `StreamingResponse`, a `FileResponse` and a file sent with `http.response.pathsend` go out as they are.

### Flask

The middleware renders a page whose body is complete when the app returns it: a list (what `render_template` gives), or a response with a `Content-Length`. A generator without a length (`stream_with_context`, `stream_template`) goes out as it is, and so does `send_file`.

### Django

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

Django's own template language has no helper yet. Write the tag as the [Islands guide](./islands#from-a-server-template) shows, with `ssr` as its first attribute, and the middleware renders it all the same:

```jinja
<mariner-island ssr name="cart" props="{{ props_json }}"></mariner-island>
```

### Compression

The middleware must see the page uncompressed: a compressed one goes out as it is.

- **FastAPI and Starlette:** add `GZipMiddleware` after `MarinerASGIMiddleware`. The last one added is the outermost.
- **Django:** its `GZipMiddleware` runs inside the application the Mariner middleware wraps. Leave compression to the server in front (nginx, a CDN).

## In Development

```bash
export MARINER_RENDER_URL=http://localhost:3000/cdn/_mariner/render
export MARINER_RENDER_TIMEOUT=6   # sail dev takes up to 5 seconds, an app's first render the longest
```

Your pages then render the apps from their source. The layout loads `sail dev`'s scripts instead of the build's ([While You Develop](./backends#while-you-develop)).

## Configuration

The middlewares read the environment by themselves. To set something in code, give them a `MarinerConfig`. What you pass wins over the environment:

```python
from mariner_fe import MarinerASGIMiddleware, MarinerConfig

config = MarinerConfig.from_env(base="/shop", forward_cookies=("mariner_seed", "mariner_release"))
app.add_middleware(MarinerASGIMiddleware, config=config)
```

What each setting does, and its default, is on [From Your Backend](./backends#settings).

| Environment                    | `MarinerConfig`                                                           |
| ------------------------------ | ------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `url`                                                                     |
| `MARINER_RENDER_SECRET`        | `secret`                                                                  |
| `MARINER_RENDER_TIMEOUT`       | `timeout`, in seconds                                                     |
| `MARINER_STREAM`               | `stream`: `"in-order"` or `"any-order"`                                   |
| `MARINER_BASE`                 | `base`                                                                    |
| `MARINER_ISLAND_REDIRECTS`     | `island_redirects`                                                        |
| `MARINER_PROXY`                | `proxy`                                                                   |
| `MARINER_PAGE_FORM`            | `form`: `"pipe"` or `"json"`                                              |
| `MARINER_RENDER_SOCKET`        | `socket`                                                                  |
| `MARINER_RENDER_SOCKET_BUFFER` | `socket_buffer`                                                           |
| none                           | `forward_headers`: the headers to [forward](./backends#what-is-forwarded) |
| none                           | `forward_cookies`: the cookies to forward, all of them when `None`        |

### Behind a Load Balancer

The apps get the page's URL from the request as the server hands it over, not from your framework's settings. Have the server take the scheme from the load balancer (Uvicorn's `--proxy-headers`), or wrap Werkzeug's `ProxyFix` outside the middleware.

## Limits

- Django's own template language has no helper yet ([Django](#django)).
- The package is not on PyPI yet ([Install](#install)).
- What every backend shares: [Limits](./backends#limits).

## Advanced

### The Helpers in Detail

```python
mariner_island(name, props=None, *, fallback='', id=None, loading=None, timeout=None, src=None, ssr=True, attributes=None)
mariner_cargo(app, data, nonce=None)
```

- The props are written as JSON with non-ASCII text as it is.
- In `attributes`, `True` writes the name alone, `False` and `None` nothing.
- Both helpers return `Markup`, so autoescaping leaves them alone.
- For other template engines, `mariner_fe.island_html()` and `mariner_fe.cargo_html()` return the same as plain strings.

[What the Helpers Write](./backends#what-the-helpers-write) has the rest.

### Streamed Pages

Set `MARINER_STREAM`, or `stream="in-order"` in the config ([the two orders](./backends#streamed-pages)). Each part reaches the server as it comes: as an ASGI body message, or as the next part of the WSGI iterable. A WSGI server that collects the iterable before sending it undoes the streaming.

### Over a Unix Socket

Set `MARINER_RENDER_SOCKET` ([what it does](./backends#over-a-unix-socket)). It works with both middlewares, but not on Windows.

### Good to Know

- **The `asgi` extra:** with it, the call waits on the event loop, through aiohttp. Its connections are kept for the next page view, in one pool per event loop (each uvicorn worker has its own). A proxy set in the environment or the system applies.
- **Without the extra** the middleware works too, but it makes each call in a worker thread and says so once in the log. That costs your process more: on our benchmark, the extra took 28–40% off Python's CPU per streamed page view. It adds about 10 MB to each process. A `MarinerPages(config, client=…)` with a client of your own also runs in threads.
- **The timeout** on the ASGI side covers the call until the answer's first part. On the WSGI side it is `http.client`'s: it bounds the connection and each wait for bytes.
- **Warnings** go to the logger `mariner_fe`.
- **When Mariner stops halfway**, the body the middleware gave the server raises a `PageEndpointError`, and the server drops the connection.
- **Django's cache middleware** keeps the page as the template made it, and the Mariner middleware renders that copy on each request.
- **CSP:** give `mariner_cargo()` your page's nonce.

### Calling Mariner Yourself

For a server that makes its pages another way, without the middleware:

| Call                                                                 | What you get                                                                                                                                                                              |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MarinerPages(config).pipe(body, headers, url=…, request_headers=…)` | A `PipedPage`: the `headers` to send and the page's parts to iterate, with everything the middleware does. `status` is `302` when [an island redirected](./backends#an-island-s-redirect) |
| `MarinerPages(config).render(…)`                                     | The page's bytes and headers, read whole                                                                                                                                                  |
| `PageClient(config).pipe(PageCall(…))`                               | Mariner's answer alone (`PipedAnswer`), its body unread                                                                                                                                   |
| `PageClient(config).post(payload)`                                   | The [JSON form](./backends#the-json-form)'s answer, as a `PageAnswer`                                                                                                                     |

In a coroutine, use `pipe_async`, `parts_async` and `render_async`.
