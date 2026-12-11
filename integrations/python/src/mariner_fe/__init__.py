"""Mariner islands in Python pages (server rendering, experimental).

``mariner_island()``/``island_html()`` write the island tags, ``mariner_cargo()``/``cargo_html()`` an app's cargo
script, and the ASGI and WSGI middlewares send each page holding islands to Mariner's page endpoint
(``POST /{rootBase}/_mariner/page``), which renders its ``ssr`` islands.
"""

from .asgi import MarinerASGIMiddleware
from .client import PageAnswer, PageClient, PageEndpointError
from .config import DEFAULT_FORWARD_HEADERS, DEFAULT_TIMEOUT, MarinerConfig
from .html import cargo_html, escape_html, island_html, props_json
from .page import MarinerPages
from .wsgi import MarinerWSGIMiddleware

__all__ = [
    "DEFAULT_FORWARD_HEADERS",
    "DEFAULT_TIMEOUT",
    "MarinerASGIMiddleware",
    "MarinerConfig",
    "MarinerPages",
    "MarinerWSGIMiddleware",
    "PageAnswer",
    "PageClient",
    "PageEndpointError",
    "cargo_html",
    "escape_html",
    "island_html",
    "props_json",
]
