"""The WSGI middleware (Flask, Django's WSGI handler, any WSGI app)."""

from __future__ import annotations

import logging
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional
from wsgiref.util import request_uri

from .config import MarinerConfig
from .page import Headers, MarinerPages, header, is_page

WsgiApp = Callable[[Dict[str, Any], Callable[..., Any]], Iterable[bytes]]


class MarinerWSGIMiddleware:
    """Renders a page's ``ssr`` islands through Mariner's page endpoint.

    It holds a ``200`` HTML response that is complete when the app returns it (a list or tuple, a Django
    response that is not streaming, or one with a ``Content-Length``; a file wrapper or a generator without a
    length passes through as it comes), pipes the page through the endpoint and gives the server the answer as it
    arrives (the JSON form: whole, one part; with ``island_redirects``, an island's redirect as a ``302``); in proxy
    mode it only adds ``Mariner-Base`` and ``Mariner-Island-Redirects``.

    Flask: ``app.wsgi_app = MarinerWSGIMiddleware(app.wsgi_app)``; Django: ``application =
    MarinerWSGIMiddleware(get_wsgi_application())``.
    """

    def __init__(
        self,
        app: WsgiApp,
        config: Optional[MarinerConfig] = None,
        *,
        pages: Optional[MarinerPages] = None,
        logger: Optional[logging.Logger] = None,
    ) -> None:
        self.app = app
        self.pages = pages or MarinerPages(config, logger=logger)

    def __call__(self, environ: Dict[str, Any], start_response: Callable[..., Any]) -> Iterable[bytes]:
        request_headers = _request_headers(environ)
        proxied = self.pages.proxied(request_headers)
        method = str(environ.get("REQUEST_METHOD", "GET"))
        held: Dict[str, Any] = {}
        written: List[bytes] = []

        def capture(status: str, headers: List[tuple], exc_info: Any = None) -> Callable[[bytes], None]:
            pairs: Headers = [(str(name), str(value)) for name, value in headers]
            code = _status_code(status)
            if exc_info is not None or proxied or not is_page(method, code, pairs):
                held.clear()
                held["sent"] = True
                if proxied and exc_info is None:
                    pairs = self.pages.for_proxy(pairs)
                return start_response(status, pairs, exc_info) if exc_info is not None else start_response(status, pairs)
            held.update(status=status, headers=pairs)
            return written.append

        result = self.app(environ, capture)
        if held.get("sent"):
            return result
        iterator: Optional[Iterator[bytes]] = None
        first: List[bytes] = []
        if not held:
            # An app that calls start_response once its iterable is read: read its first part
            iterator = iter(result)
            for part in iterator:
                first.append(part)
                break
            if held.get("sent") or not held:
                return _chained(result, first, iterator)
        if not _complete(result, held["headers"], environ):
            start_response(held["status"], held["headers"])
            return _chained(result, written + first, iterator)
        try:
            parts = written + first + list(iterator if iterator is not None else result)
        finally:
            close = getattr(result, "close", None)
            if close is not None:
                close()
        page = self.pages.pipe(
            b"".join(parts), held["headers"], url=request_uri(environ, include_query=True), request_headers=request_headers
        )
        start_response("302 Found" if page.status == 302 else held["status"], page.headers)
        # Its parts as they arrive (the server closes it); an answer that breaks off raises: the server aborts the response
        return page


def _complete(result: Any, headers: Headers, environ: Dict[str, Any]) -> bool:
    """Whether the response's body is all there (a page), not a stream or a file."""
    wrapper = environ.get("wsgi.file_wrapper")
    if isinstance(wrapper, type) and isinstance(result, wrapper):
        return False
    if type(result).__name__ == "FileWrapper":
        return False
    if isinstance(result, (list, tuple)):
        return True
    streaming = getattr(result, "streaming", None)  # Django's responses
    if streaming is not None:
        return streaming is False
    return header(headers, "content-length") is not None


def _chained(result: Iterable[bytes], first: List[bytes], iterator: Optional[Iterator[bytes]]) -> Iterable[bytes]:
    """The parts already read, then the rest, closing the app's iterable at the end."""
    if not first and iterator is None:
        return result
    return _Chained(result, first, iterator if iterator is not None else iter(result))


class _Chained:
    def __init__(self, result: Iterable[bytes], first: List[bytes], rest: Iterator[bytes]) -> None:
        self._result = result
        self._first = first
        self._rest = rest

    def __iter__(self) -> Iterator[bytes]:
        yield from self._first
        yield from self._rest

    def close(self) -> None:
        close = getattr(self._result, "close", None)
        if close is not None:
            close()


def _status_code(status: str) -> int:
    try:
        return int(status.split(" ", 1)[0])
    except ValueError:
        return 0


def _request_headers(environ: Dict[str, Any]) -> Dict[str, str]:
    headers: Dict[str, str] = {}
    for key, value in environ.items():
        if key.startswith("HTTP_"):
            headers[key[5:].replace("_", "-").lower()] = str(value)
    if environ.get("CONTENT_TYPE"):
        headers["content-type"] = str(environ["CONTENT_TYPE"])
    return headers
