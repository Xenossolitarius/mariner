"""What the ASGI and WSGI middlewares share: which responses are pages, the call, the answer applied, and the
failure path (the page as it was, its islands left to the browser)."""

from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass
from typing import Any, List, Mapping, Optional, Sequence, Tuple

from .client import PageAnswer, PageClient, PageEndpointError
from .config import MarinerConfig, forwarded

Headers = List[Tuple[str, str]]

#: The request header Mariner in front sends (`sail serve --proxy`, `sail dev --proxy`)
PROXY_HEADER = "mariner-proxy"
#: The response header telling Mariner in front the page base
BASE_HEADER = "Mariner-Base"
#: The page headers the answer depends on
PAGE_HEADERS = ("cache-control", "content-security-policy", "vary")

_ISLAND = re.compile(rb"<mariner-island", re.IGNORECASE)
#: The island helper's exact form, which the failure path turns into a client-only island
_SSR_FORM = b"<mariner-island ssr "
_CLIENT_FORM = b"<mariner-island "
_CHARSET = re.compile(r"charset\s*=\s*\"?([^\s;\"]+)", re.IGNORECASE)


def header(headers: Sequence[Tuple[str, str]], name: str) -> Optional[str]:
    """Every value of a header joined with ``, `` (None when there is none); the name in any case."""
    name = name.lower()
    values = [value for key, value in headers if key.lower() == name]
    return ", ".join(values) if values else None


def is_html(headers: Sequence[Tuple[str, str]]) -> bool:
    """An HTML page (or a response of no type), not a download."""
    if (header(headers, "content-disposition") or "").strip().lower().startswith("attachment"):
        return False
    content_type = header(headers, "content-type")
    return content_type is None or content_type.strip().lower().startswith("text/html")


def is_page(method: str, status: int, headers: Sequence[Tuple[str, str]]) -> bool:
    """A response the middleware renders: a 200 HTML page to a request that is not ``HEAD``, not compressed, not a
    file (a response with ``Accept-Ranges``, what file responses send)."""
    if method.upper() == "HEAD" or status != 200 or not is_html(headers):
        return False
    encoding = (header(headers, "content-encoding") or "").strip().lower()
    ranges = (header(headers, "accept-ranges") or "").strip().lower()
    return encoding in ("", "identity") and ranges in ("", "none")


def charset_of(headers: Sequence[Tuple[str, str]]) -> str:
    match = _CHARSET.search(header(headers, "content-type") or "")
    return match.group(1) if match else "utf-8"


@dataclass
class _Page:
    charset: str
    payload: dict


class MarinerPages:
    """The page endpoint's side in the backend: ``render`` (and ``render_async``) takes a page's bytes and its
    response headers and gives them back, its ``ssr`` islands rendered, or as they were with those islands left to
    the browser; it never raises."""

    def __init__(
        self,
        config: Optional[MarinerConfig] = None,
        *,
        client: Optional[PageClient] = None,
        logger: Optional[logging.Logger] = None,
    ) -> None:
        self.config = config or MarinerConfig.from_env()
        self.client = client or PageClient(self.config)
        self.logger = logger or logging.getLogger("mariner_fe")

    def proxied(self, request_headers: Mapping[str, str]) -> bool:
        """Mariner is in front (the request's ``Mariner-Proxy`` header, or ``MARINER_PROXY``): it renders the page."""
        return self.config.proxy or bool((request_headers.get(PROXY_HEADER) or "").strip())

    def for_proxy(self, headers: Headers) -> Headers:
        """Proxy mode: the page goes as it is, with ``Mariner-Base`` when configured, unless it has one."""
        base = self.config.base.strip()
        if base and is_html(headers) and header(headers, BASE_HEADER) is None:
            return [*headers, (BASE_HEADER, base)]
        return headers

    def render(self, body: bytes, headers: Headers, *, url: str, request_headers: Mapping[str, str]) -> Tuple[bytes, Headers]:
        try:
            page = self._prepare(body, headers, url, request_headers)
            if page is None:
                return body, headers
            answer = self.client.post(page.payload)
            return self._applied(page, answer, headers)
        except Exception as error:  # never take the page down
            return self._failed(body, headers, error)

    async def render_async(
        self, body: bytes, headers: Headers, *, url: str, request_headers: Mapping[str, str]
    ) -> Tuple[bytes, Headers]:
        try:
            page = self._prepare(body, headers, url, request_headers)
            if page is None:
                return body, headers
            try:
                answer = await asyncio.wait_for(asyncio.to_thread(self.client.post, page.payload), self.config.timeout)
            except asyncio.TimeoutError:
                raise PageEndpointError(f"the page endpoint did not answer within {self.config.timeout} s") from None
            return self._applied(page, answer, headers)
        except Exception as error:  # never take the page down
            return self._failed(body, headers, error)

    def _prepare(self, body: bytes, headers: Headers, url: str, request_headers: Mapping[str, str]) -> Optional[_Page]:
        if not _ISLAND.search(body):
            return None
        charset = charset_of(headers)
        try:
            html = body.decode(charset)
        except (LookupError, UnicodeDecodeError):
            raise PageEndpointError(f"the page is not {charset} text") from None
        payload: dict[str, Any] = {
            "html": html,
            "request": {
                "url": url,
                "headers": forwarded(request_headers, self.config.forward_headers, self.config.forward_cookies),
            },
        }
        page_headers = {name: value for name in PAGE_HEADERS if (value := header(headers, name))}
        if page_headers:
            payload["headers"] = page_headers
        base = self.config.base.strip()
        if base:
            if not base.startswith("/") or base.startswith("//"):
                raise PageEndpointError(f"MARINER_BASE is not a path starting with /: {base}")
            payload["base"] = base
        return _Page(charset, payload)

    def _applied(self, page: _Page, answer: PageAnswer, headers: Headers) -> Tuple[bytes, Headers]:
        body = answer.html.encode(page.charset, errors="xmlcharrefreplace")
        out = [(name, value) for name, value in headers if name.lower() != "content-length"]
        if answer.cache_control is not None:
            out = [(name, value) for name, value in out if name.lower() != "cache-control"]
            out.append(("Cache-Control", answer.cache_control))
        if answer.vary:
            out = merged_vary(out, answer.vary)
        out.extend(("Set-Cookie", cookie) for cookie in answer.cookies)
        out.append(("Content-Length", str(len(body))))
        left = [_described(island) for island in answer.islands if island.get("error")]
        if left:
            self.logger.warning("Mariner: islands left to the browser: %s", "; ".join(left))
        return body, out

    def _failed(self, body: bytes, headers: Headers, error: Exception) -> Tuple[bytes, Headers]:
        self.logger.warning("Mariner: the page endpoint failed, the page's islands render in the browser: %s", error)
        return without_ssr(body, headers)


def without_ssr(body: bytes, headers: Headers) -> Tuple[bytes, Headers]:
    """Every ``<mariner-island ssr `` turned into ``<mariner-island ``: those islands mount in the browser."""
    if _SSR_FORM not in body:
        return body, headers
    body = body.replace(_SSR_FORM, _CLIENT_FORM)
    if header(headers, "content-length") is None:
        return body, headers
    out = [(name, value) for name, value in headers if name.lower() != "content-length"]
    out.append(("Content-Length", str(len(body))))
    return body, out


def merged_vary(headers: Headers, vary: str) -> Headers:
    """The page's ``Vary`` with the answer's names added (once each; ``*`` stays ``*``)."""
    names = [part.strip() for value in (header(headers, "vary") or "").split(",") if (part := value.strip())]
    if "*" in names:
        return headers
    known = {name.lower() for name in names}
    added = []
    for name in (part.strip() for part in vary.split(",")):
        if name and name.lower() not in known:
            known.add(name.lower())
            added.append(name)
    if not added:
        return headers
    out = [(key, value) for key, value in headers if key.lower() != "vary"]
    out.append(("Vary", ", ".join(names + added)))
    return out


def _described(island: dict) -> str:
    name = str(island.get("app", "?"))
    if island.get("id"):
        name += f" ({island['id']})"
    return f"{name}: {island.get('error')}"
