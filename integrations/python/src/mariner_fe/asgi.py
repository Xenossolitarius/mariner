"""The ASGI middleware (FastAPI, Starlette, Django's ASGI handler, any ASGI app)."""

from __future__ import annotations

import logging
from typing import Any, Awaitable, Callable, Dict, MutableMapping, Optional
from urllib.parse import quote

from .config import MarinerConfig
from .page import Headers, MarinerPages, is_page

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]


class MarinerASGIMiddleware:
    """Renders a page's ``ssr`` islands through Mariner's page endpoint.

    It holds a ``200`` HTML response whose body comes in one message (a streamed response, one whose first body
    message says ``more_body``, or a file sent with ``http.response.pathsend``, passes through), pipes the page
    through the endpoint and sends the answer to the browser as it arrives (the JSON form: whole, in one message; with
    ``island_redirects``, an island's redirect as a ``302``); in proxy mode it only adds ``Mariner-Base`` and
    ``Mariner-Island-Redirects``. The call and each part of the answer are awaited on the event loop (the ``asgi``
    extra's async client; without it, in worker threads, warned once).

    ``app = MarinerASGIMiddleware(app)``, or with FastAPI and Starlette ``app.add_middleware(MarinerASGIMiddleware)``.
    """

    def __init__(
        self,
        app: Callable[[Scope, Receive, Send], Awaitable[None]],
        config: Optional[MarinerConfig] = None,
        *,
        pages: Optional[MarinerPages] = None,
        logger: Optional[logging.Logger] = None,
    ) -> None:
        self.app = app
        self.pages = pages or MarinerPages(config, logger=logger)
        # The ASGI path's client made now: without the `asgi` extra, its warning at startup
        self.pages.async_client

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        request_headers = _request_headers(scope)
        proxied = self.pages.proxied(request_headers)
        method = str(scope.get("method", "GET"))
        held: Optional[Message] = None
        passing = False

        async def wrapped(message: Message) -> None:
            nonlocal held, passing
            if passing:
                await send(message)
                return
            kind = message.get("type")
            if kind == "http.response.start":
                headers = _decoded(message.get("headers", []))
                status = int(message.get("status", 200))
                if proxied:
                    passing = True
                    await send({**message, "headers": _encoded(self.pages.for_proxy(headers))})
                elif message.get("trailers") or not is_page(method, status, headers):
                    passing = True
                    await send(message)
                else:
                    held = message
                return
            if kind == "http.response.body" and held is not None:
                start, held = held, None
                passing = True
                if message.get("more_body", False):
                    # Streamed: it goes as it comes
                    await send(start)
                    await send(message)
                    return
                page = await self.pages.pipe_async(
                    bytes(message.get("body", b"")),
                    _decoded(start.get("headers", [])),
                    url=_request_url(scope, request_headers),
                    request_headers=request_headers,
                )
                try:
                    await send({**start, "status": page.status, "headers": _encoded(page.headers)})
                    # Each part as it arrives; an answer that breaks off raises: the server aborts the response
                    async for part, last in page.parts_async():
                        await send({"type": "http.response.body", "body": part, "more_body": not last})
                finally:
                    await page.aclose()
                return
            if held is not None:
                # A file (`http.response.pathsend`) or another extension's message: no page to render
                start, held = held, None
                passing = True
                await send(start)
            await send(message)

        await self.app(scope, receive, wrapped)


def _decoded(raw: Any) -> Headers:
    return [(bytes(name).decode("latin-1"), bytes(value).decode("latin-1")) for name, value in raw]


def _encoded(headers: Headers) -> list:
    return [(name.lower().encode("latin-1"), value.encode("latin-1")) for name, value in headers]


def _request_headers(scope: Scope) -> Dict[str, str]:
    headers: Dict[str, str] = {}
    for raw_name, raw_value in scope.get("headers", []):
        name = bytes(raw_name).decode("latin-1").lower()
        value = bytes(raw_value).decode("latin-1")
        if name in headers:
            headers[name] += ("; " if name == "cookie" else ", ") + value
        else:
            headers[name] = value
    return headers


def _request_url(scope: Scope, headers: Dict[str, str]) -> str:
    scheme = str(scope.get("scheme", "http"))
    host = headers.get("host")
    if not host:
        server = scope.get("server")
        host = f"{server[0]}:{server[1]}" if server else "localhost"
    raw_path = scope.get("raw_path")
    path = bytes(raw_path).decode("latin-1") if raw_path else quote(str(scope.get("root_path", "")) + str(scope.get("path", "/")))
    query = bytes(scope.get("query_string", b"")).decode("latin-1")
    return f"{scheme}://{host}{path}" + (f"?{query}" if query else "")


__all__ = ["MarinerASGIMiddleware"]
