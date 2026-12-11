"""The bench's Python backend (packages/mariner/bench, scenarios/backends.ts): an ASGI app under uvicorn that writes the
bench's pages with Jinja2 and the Mariner Python package's helper (mariner_island), its ASGI middleware rendering their
ssr islands through Mariner's page endpoint. The package's own settings from the environment (MARINER_RENDER_URL,
MARINER_RENDER_SECRET, MARINER_RENDER_TIMEOUT, MARINER_STREAM); the bench runs it against the package it measures
(PYTHONPATH, lib/backends.ts) in a venv of its own (uvicorn, Jinja2, the package's `asgi` extra: aiohttp).
BENCH_PYTHON_HTTP names the ASGI path's client when the scenario chooses one (`threads`: the WSGI path's client in
worker threads, as without the extra; `aiohttp`: the extra's); unset, the package's default (aiohttp, installed here).

    python app.py --port 4982 --pages pages.json

pages.json: the pages' parts around their islands and each page's islands (lib/pages.mjs PAGE_PARTS, THREE, HEAVY), so
the page is the bench site's own, its islands written by the helper. Each page at /{name}.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import socket

import uvicorn
from jinja2 import Environment
from markupsafe import Markup, escape

from mariner_fe import MarinerASGIMiddleware, MarinerConfig
from mariner_fe.jinja import install

# lib/pages.mjs pageHtml, with each island written by the package's helper
LAYOUT = (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
    "<title>{{ title }}</title>{{ recorder }}<script src=\"{{ root }}/importmap.js\"></script>"
    '<script type="module" async src="{{ root }}/mariner-island.js"></script>'
    "<style>{{ style }}</style></head>"
    "<body><header><h1>{{ title }}</h1>{{ nav }}</header><main>\n"
    "{% for island in islands %}<section>{{ mariner_island(island.app, island.props, id=island.id, fallback=island.fallback) }}"
    "</section>\n{% if loop.index0 < 2 %}{{ paragraphs }}{% endif %}\n"
    "{% endfor %}</main><footer><p>The site's footer.</p></footer></body></html>"
)

HEADERS = [(b"content-type", b"text/html; charset=utf-8"), (b"cache-control", b"no-cache")]


def site(file: str):
    with open(file, encoding="utf-8") as handle:
        pages = json.load(handle)
    template = install(Environment(autoescape=True)).from_string(LAYOUT)
    views = {}
    for name, page in pages["pages"].items():
        islands = [
            {**island, "fallback": Markup(f'<p class="fallback">Loading {escape(island["app"])}…</p>')}
            for island in page["islands"]
        ]
        views[f"/{name}"] = {
            "title": page["title"],
            "root": pages["root"],
            "recorder": Markup(pages["recorder"]),
            "nav": Markup(pages["nav"]),
            "paragraphs": Markup(pages["paragraphs"]),
            "style": Markup(pages["style"]),
            "islands": islands,
        }

    async def app(scope, receive, send):
        if scope["type"] != "http":
            return
        view = views.get(scope["path"]) if scope["method"] == "GET" else None
        if view is None:
            await send({"type": "http.response.start", "status": 404, "headers": [(b"content-type", b"text/plain")]})
            await send({"type": "http.response.body", "body": b"not found"})
            return
        body = template.render(view).encode()
        await send({"type": "http.response.start", "status": 200, "headers": HEADERS})
        await send({"type": "http.response.body", "body": body})

    return app


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=4982)
    parser.add_argument("--pages", default="pages.json")
    options = parser.parse_args()
    config = MarinerConfig.from_env()
    http = os.environ.get("BENCH_PYTHON_HTTP")
    if http:
        from mariner_fe import MarinerPages, aio

        clients = {"threads": aio.ThreadPageClient, "aiohttp": aio.AiohttpPageClient}
        app = MarinerASGIMiddleware(site(options.pages), pages=MarinerPages(config, async_client=clients[http](config)))
    else:
        app = MarinerASGIMiddleware(site(options.pages), config)
    # Both loopback addresses: k6 dials the one that answers, Node's clients either
    sockets = []
    for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        sock = socket.socket(family, socket.SOCK_STREAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((host, options.port))
        sockets.append(sock)
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning", access_log=False, lifespan="off"))
    print(f"bench Python backend on http://localhost:{options.port}", flush=True)
    asyncio.run(server.serve(sockets=sockets))


if __name__ == "__main__":
    main()
