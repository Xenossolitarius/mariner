"""Mariner islands in Python pages (server rendering, experimental).

``mariner_island()``/``island_html()`` write the island tags, ``mariner_cargo()``/``cargo_html()`` an app's cargo
script, and the ASGI and WSGI middlewares pipe each page holding islands through Mariner's page endpoint
(``POST /{rootBase}/_mariner/page``), which renders its ``ssr`` islands; with ``form="json"`` (``MARINER_PAGE_FORM``)
they post it in the endpoint's JSON form instead.
"""

from .asgi import MarinerASGIMiddleware
from .client import PageAnswer, PageCall, PageClient, PageEndpointError, PipedAnswer
from .config import (
    DEFAULT_FORWARD_HEADERS,
    DEFAULT_SOCKET_BUFFER,
    DEFAULT_TIMEOUT,
    FORM_JSON,
    FORM_PIPE,
    STREAM_ANY_ORDER,
    STREAM_BUFFERED,
    STREAM_IN_ORDER,
    MarinerConfig,
)
from .html import cargo_html, escape_html, island_html, props_json
from .page import MarinerPages, PipedPage
from .wsgi import MarinerWSGIMiddleware

__all__ = [
    "DEFAULT_FORWARD_HEADERS",
    "DEFAULT_SOCKET_BUFFER",
    "DEFAULT_TIMEOUT",
    "FORM_JSON",
    "FORM_PIPE",
    "MarinerASGIMiddleware",
    "MarinerConfig",
    "MarinerPages",
    "MarinerWSGIMiddleware",
    "PageAnswer",
    "PageCall",
    "PageClient",
    "PageEndpointError",
    "PipedAnswer",
    "PipedPage",
    "STREAM_ANY_ORDER",
    "STREAM_BUFFERED",
    "STREAM_IN_ORDER",
    "cargo_html",
    "escape_html",
    "island_html",
    "props_json",
]
