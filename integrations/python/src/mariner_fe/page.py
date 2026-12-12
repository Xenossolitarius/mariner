"""What the ASGI and WSGI middlewares share: which responses are pages, the call, the answer applied, and the
failure path (the page as it was, its islands left to the browser)."""

from __future__ import annotations

import asyncio
import codecs
import json
import logging
import re
from dataclasses import dataclass
from typing import Any, AsyncIterator, Callable, Iterator, List, Mapping, Optional, Sequence, Tuple, Union

from .aio import AsyncPageClient, AsyncPipedAnswer, ThreadPageClient, default_client
from .client import (
    ISLAND_ERRORS_HEADER,
    ISLAND_REDIRECT_HEADER,
    PageAnswer,
    PageCall,
    PageClient,
    PageEndpointError,
    PipedAnswer,
    first_part,
)
from .config import FORM_JSON, FORM_PIPE, STREAM_BUFFERED, MarinerConfig, forwarded

Headers = List[Tuple[str, str]]

#: The request header Mariner in front sends (`sail serve --proxy`, `sail dev --proxy`)
PROXY_HEADER = "mariner-proxy"
#: The response header telling Mariner in front the page base
BASE_HEADER = "Mariner-Base"
#: The response header telling Mariner in front to answer an island's redirect as the page's
REDIRECTS_HEADER = "Mariner-Island-Redirects"
#: The page headers the answer depends on
PAGE_HEADERS = ("cache-control", "content-security-policy", "vary")
#: The page's headers a redirect in its place does not carry: they say what the body is
BODY_HEADERS = (
    "content-disposition",
    "content-encoding",
    "content-language",
    "content-length",
    "content-type",
    "etag",
    "last-modified",
)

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


class PipedPage:
    """A page as it goes to the visitor: its ``status`` (200; 302: an island's redirect in place of the page, its body
    empty), its ``headers``, then its parts as the page endpoint's answer arrives (iterated in a WSGI server,
    ``parts_async`` in an ASGI one); ``close`` (``aclose``) ends the call. A page that went to no call (no island, a
    failure) is one part. An answer that breaks off after its first part: one warning, then a ``PageEndpointError``
    from the iteration (the server aborts the response: the visitor sees no whole page). A page ``pipe_async`` gave is
    read with ``parts_async``."""

    def __init__(
        self,
        headers: Headers,
        first: bytes,
        answer: Optional[Union[PipedAnswer, AsyncPipedAnswer]] = None,
        recode: Optional[Callable[[bytes, bool], bytes]] = None,
        logger: Optional[logging.Logger] = None,
        status: int = 200,
    ) -> None:
        self.status = status
        self.headers = headers
        self._first: Optional[bytes] = first
        self._answer = answer
        self._recode = recode
        self._logger = logger

    def _next(self) -> Tuple[bytes, bool]:
        """The next part (maybe empty) and whether it is the last; a sync read of the answer."""
        if self._first is not None:
            return self._taken_first()
        answer = self._answer
        if answer is None:
            return b"", True
        if not isinstance(answer, PipedAnswer):
            raise TypeError("a page pipe_async gave is read with parts_async()")
        try:
            part = answer.read()
        except PageEndpointError as error:
            self._broke(error)
            raise
        return self._part(part, answer.done)

    async def _next_async(self) -> Tuple[bytes, bool]:
        """The next part (maybe empty) and whether it is the last, awaited (a sync answer's wait in a thread)."""
        if self._first is not None:
            return self._taken_first()
        answer = self._answer
        if answer is None:
            return b"", True
        try:
            if isinstance(answer, PipedAnswer):
                part = answer.read() if answer.done else await asyncio.to_thread(answer.read)
            else:
                part = await answer.read()
        except PageEndpointError as error:
            self._broke(error)
            raise
        return self._part(part, answer.done)

    def _taken_first(self) -> Tuple[bytes, bool]:
        first, self._first = self._first or b"", None
        return first, self._answer is None or (self._answer.done and self._recode is None)

    def _part(self, part: bytes, done: bool) -> Tuple[bytes, bool]:
        if self._recode is not None:
            return self._recode(part, not part), not part
        return part, not part or done

    def _broke(self, error: PageEndpointError) -> None:
        if self._logger is not None:
            self._logger.warning("Mariner: the page endpoint's answer broke off, the page is cut short: %s", error)

    def __iter__(self) -> Iterator[bytes]:
        try:
            while True:
                part, last = self._next()
                if part:
                    yield part
                if last:
                    return
        finally:
            self.close()

    async def parts_async(self) -> AsyncIterator[Tuple[bytes, bool]]:
        """Each part with whether it is the last, each wait for the answer awaited."""
        try:
            while True:
                part, last = await self._next_async()
                if part or last:
                    yield part, last
                if last:
                    return
        finally:
            await self.aclose()

    def read_all(self) -> bytes:
        """Every part joined (an answer that broke off: the page as far as it came)."""
        parts = []
        try:
            while True:
                part, last = self._next()
                parts.append(part)
                if last:
                    break
        except PageEndpointError:
            pass
        finally:
            self.close()
        return b"".join(parts)

    async def read_all_async(self) -> bytes:
        """``read_all``, each wait for the answer awaited."""
        parts = []
        try:
            async for part, _ in self.parts_async():
                parts.append(part)
        except PageEndpointError:
            pass
        return b"".join(parts)

    def close(self) -> None:
        if self._answer is not None:
            self._answer.close()

    async def aclose(self) -> None:
        if isinstance(self._answer, AsyncPipedAnswer):
            await self._answer.aclose()
        elif self._answer is not None:
            self._answer.close()


class MarinerPages:
    """The page endpoint's side in the backend: ``pipe`` (and ``pipe_async``) takes a page's bytes and its response
    headers and gives the page as it goes to the visitor, its ``ssr`` islands rendered (streamed as it arrives when
    ``stream`` says so), or as it was with those islands left to the browser; ``render`` (``render_async``) the same
    read whole. None of them raises before the page's first part. With ``form`` ``json`` the page goes in the
    endpoint's JSON form (``PageClient.post``) and comes back whole, one part: buffered only. With
    ``island_redirects``, a page whose island redirected while it rendered comes back from ``pipe`` (``pipe_async``) as
    a ``302`` to where it went (``PipedPage.status``; buffered answers only); ``render`` has no status to give, so it
    gives the page.

    ``client`` is the WSGI path's (``PageClient``), ``async_client`` the ASGI path's (``async_client``: the ``asgi``
    extra's, else ``client`` in worker threads)."""

    def __init__(
        self,
        config: Optional[MarinerConfig] = None,
        *,
        client: Optional[PageClient] = None,
        async_client: Optional[AsyncPageClient] = None,
        logger: Optional[logging.Logger] = None,
    ) -> None:
        self.config = config or MarinerConfig.from_env()
        self.client = client or PageClient(self.config)
        self._async_client = async_client
        self._client_given = client is not None
        self.logger = logger or logging.getLogger("mariner_fe")
        form = self.config.form
        if form not in (FORM_PIPE, FORM_JSON):
            self.logger.warning("Mariner: the page form %r is neither pipe nor json; the pipe is used", form)
        #: The page endpoint's form in use: ``pipe`` or ``json``
        self.form = FORM_JSON if form == FORM_JSON else FORM_PIPE
        self._json = self.form == FORM_JSON
        stream = self.config.stream
        if self._json and stream and stream != STREAM_BUFFERED:
            self.logger.warning("Mariner: the JSON form is buffered only; MARINER_STREAM=%s is ignored", stream)

    @property
    def async_client(self) -> AsyncPageClient:
        """The ASGI path's client, made when first asked: the ``asgi`` extra's async client, else (or for a ``client``
        given alone) ``client`` in worker threads, the extra missing warned once per process."""
        if self._async_client is None:
            if self._client_given:
                self._async_client = ThreadPageClient(self.config, self.client)
            else:
                self._async_client = default_client(self.config, self.logger)
        return self._async_client

    def proxied(self, request_headers: Mapping[str, str]) -> bool:
        """Mariner is in front (the request's ``Mariner-Proxy`` header, or ``MARINER_PROXY``): it renders the page."""
        return self.config.proxy or bool((request_headers.get(PROXY_HEADER) or "").strip())

    def for_proxy(self, headers: Headers) -> Headers:
        """Proxy mode: the page goes as it is, with ``Mariner-Base`` when configured, and ``Mariner-Island-Redirects``
        with ``island_redirects``, unless it has them."""
        if not is_html(headers):
            return headers
        base = self.config.base.strip()
        if base and header(headers, BASE_HEADER) is None:
            headers = [*headers, (BASE_HEADER, base)]
        if self.config.island_redirects and header(headers, REDIRECTS_HEADER) is None:
            headers = [*headers, (REDIRECTS_HEADER, "1")]
        return headers

    def pipe(self, body: bytes, headers: Headers, *, url: str, request_headers: Mapping[str, str]) -> PipedPage:
        """The page through the page endpoint, its first part read (the call's timeout until then); the JSON form's
        answer whole, one part. With ``island_redirects`` an island's redirect is the page's (``status`` 302)."""
        return self._pipe(body, headers, url, request_headers, self.config.island_redirects)

    def _pipe(
        self, body: bytes, headers: Headers, url: str, request_headers: Mapping[str, str], redirects: bool
    ) -> PipedPage:
        if self._json:
            return self._posted(body, headers, url, request_headers, redirects)
        try:
            call = self._prepare(body, headers, url, request_headers)
            if call is None:
                return PipedPage(headers, body)
            return self._opened(call, headers, redirects)
        except Exception as error:  # never take the page down
            return self._failed(body, headers, error)

    async def pipe_async(
        self, body: bytes, headers: Headers, *, url: str, request_headers: Mapping[str, str]
    ) -> PipedPage:
        """``pipe`` on the ASGI path's client (``async_client``), the timeout bounding the call until the answer's
        first part (the JSON form: the whole call); the page read with ``parts_async``."""
        return await self._pipe_async(body, headers, url, request_headers, self.config.island_redirects)

    async def _pipe_async(
        self, body: bytes, headers: Headers, url: str, request_headers: Mapping[str, str], redirects: bool
    ) -> PipedPage:
        if self._json:
            return await self._posted_async(body, headers, url, request_headers, redirects)
        try:
            call = self._prepare(body, headers, url, request_headers)
            if call is None:
                return PipedPage(headers, body)
            answer, first = await self.async_client.pipe(call.call)
            location = header(answer.headers, ISLAND_REDIRECT_HEADER) if redirects else None
            if location:
                # The page read to its end and left: the connection is kept for the next call
                await PipedPage([], first, answer).read_all_async()
                return _redirected(headers, location, _cookies(answer))
            return self._piped(call, headers, answer, first)
        except Exception as error:  # never take the page down
            return self._failed(body, headers, error)

    def render(self, body: bytes, headers: Headers, *, url: str, request_headers: Mapping[str, str]) -> Tuple[bytes, Headers]:
        """``pipe`` read whole: the page's bytes and headers, its ``Content-Length`` set; never raises.
        ``island_redirects`` does not apply: it gives the page."""
        page = self._pipe(body, headers, url, request_headers, False)
        return _whole(page, page.read_all())

    async def render_async(
        self, body: bytes, headers: Headers, *, url: str, request_headers: Mapping[str, str]
    ) -> Tuple[bytes, Headers]:
        page = await self._pipe_async(body, headers, url, request_headers, False)
        return _whole(page, await page.read_all_async())

    def _prepare(self, body: bytes, headers: Headers, url: str, request_headers: Mapping[str, str]) -> Optional[_Call]:
        if not _ISLAND.search(body):
            return None
        charset = charset_of(headers)
        try:
            utf8 = codecs.lookup(charset).name == "utf-8"
            page = body if utf8 else body.decode(charset).encode("utf-8")
        except (LookupError, UnicodeError):
            raise PageEndpointError(f"the page is not {charset} text") from None
        base = self.config.base.strip()
        if base and (not base.startswith("/") or base.startswith("//")):
            raise PageEndpointError(f"MARINER_BASE is not a path starting with /: {base}")
        call = PageCall(
            page=page,
            url=url,
            headers=forwarded(request_headers, self.config.forward_headers, self.config.forward_cookies),
            page_headers={name: value for name in PAGE_HEADERS if (value := header(headers, name))},
            base=base,
            stream=self.config.stream,
        )
        return _Call(call, None if utf8 else charset)

    def _opened(self, call: _Call, headers: Headers, redirects: bool) -> PipedPage:
        """The call, its answer's first part read (an answer ending before it is a failure) and its headers applied;
        with ``redirects``, an island's redirect in place of the page."""
        answer = self.client.pipe(call.call)
        first = first_part(answer)
        location = header(answer.headers, ISLAND_REDIRECT_HEADER) if redirects else None
        if location:
            # The page read to its end and left: the connection is kept for the next call
            PipedPage([], first, answer).read_all()
            return _redirected(headers, location, _cookies(answer))
        return self._piped(call, headers, answer, first)

    def _piped(
        self, call: _Call, headers: Headers, answer: Union[PipedAnswer, AsyncPipedAnswer], first: bytes
    ) -> PipedPage:
        recode = None if call.charset is None else _recoder(call.charset)
        if recode is not None:
            first = recode(first, False)
        return PipedPage(self._applied(answer, headers, recode is None), first, answer, recode, self.logger)

    def _applied(self, answer: Union[PipedAnswer, AsyncPipedAnswer], headers: Headers, same_length: bool) -> Headers:
        """The answer's headers on the page's: ``Cache-Control`` replaced, ``Vary`` merged, ``Set-Cookie`` added,
        ``X-Accel-Buffering``, ``Content-Length`` the answer's (none when it streams or the page is written in another
        charset); its islands left to the browser one warning."""
        out = [(name, value) for name, value in headers if name.lower() != "content-length"]
        cache_control = header(answer.headers, "cache-control")
        if cache_control:
            out = [(name, value) for name, value in out if name.lower() != "cache-control"]
            out.append(("Cache-Control", cache_control))
        vary = header(answer.headers, "vary")
        if vary:
            out = merged_vary(out, vary)
        out.extend(("Set-Cookie", value) for value in _cookies(answer))
        buffering = header(answer.headers, "x-accel-buffering")
        if buffering:
            out = [(name, value) for name, value in out if name.lower() != "x-accel-buffering"]
            out.append(("X-Accel-Buffering", buffering))
        if answer.length is not None and same_length:
            out.append(("Content-Length", str(answer.length)))
        report = header(answer.headers, ISLAND_ERRORS_HEADER)
        if report:
            self.logger.warning("Mariner: islands left to the browser: %s", island_errors(report))
        return out

    def _failed(self, body: bytes, headers: Headers, error: Exception) -> PipedPage:
        self.logger.warning("Mariner: the page endpoint failed, the page's islands render in the browser: %s", error)
        page, out = without_ssr(body, headers)
        return PipedPage(out, page)

    # The JSON form: the page posted in ``html``, the answer's ``html`` the page, whole

    def _posted(
        self, body: bytes, headers: Headers, url: str, request_headers: Mapping[str, str], redirects: bool
    ) -> PipedPage:
        try:
            page = self._prepare_json(body, headers, url, request_headers)
            if page is None:
                return PipedPage(headers, body)
            answer = self.client.post(page.payload)
            if redirects and answer.redirect:
                return _redirected(headers, answer.redirect, answer.cookies)
            html, out = self._applied_json(page, answer, headers)
            return PipedPage(out, html)
        except Exception as error:  # never take the page down
            return self._failed(body, headers, error)

    async def _posted_async(
        self, body: bytes, headers: Headers, url: str, request_headers: Mapping[str, str], redirects: bool
    ) -> PipedPage:
        try:
            page = self._prepare_json(body, headers, url, request_headers)
            if page is None:
                return PipedPage(headers, body)
            answer = await self.async_client.post(page.payload)
            if redirects and answer.redirect:
                return _redirected(headers, answer.redirect, answer.cookies)
            html, out = self._applied_json(page, answer, headers)
            return PipedPage(out, html)
        except Exception as error:  # never take the page down
            return self._failed(body, headers, error)

    def _prepare_json(
        self, body: bytes, headers: Headers, url: str, request_headers: Mapping[str, str]
    ) -> Optional[_Page]:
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

    def _applied_json(self, page: _Page, answer: PageAnswer, headers: Headers) -> Tuple[bytes, Headers]:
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


class _Call:
    """A call ready to go, with the page's charset when it is not UTF-8 (the answer written back in it)."""

    __slots__ = ("call", "charset")

    def __init__(self, call: PageCall, charset: Optional[str]) -> None:
        self.call = call
        self.charset = charset


@dataclass
class _Page:
    """A JSON-form call ready to go: the page's charset (the answer written back in it) and the payload."""

    charset: str
    payload: dict


def _recoder(charset: str) -> Callable[[bytes, bool], bytes]:
    """The answer's UTF-8 back in the page's charset, part by part (a character split between two parts kept for the
    next; characters the charset lacks as references; one left unfinished at the end U+FFFD's)."""
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")

    def recode(part: bytes, final: bool) -> bytes:
        return decoder.decode(part, final).encode(charset, errors="xmlcharrefreplace")

    return recode


def _cookies(answer: Union[PipedAnswer, AsyncPipedAnswer]) -> List[str]:
    return [value for name, value in answer.headers if name.lower() == "set-cookie"]


def _redirected(headers: Headers, location: str, cookies: Sequence[str]) -> PipedPage:
    """An island's redirect in place of the page: a ``302`` to ``location``, never stored, with no body; the page's
    headers without those that say what the body is, the answer's cookies after its own."""
    replaced = {*BODY_HEADERS, "cache-control", "location"}
    out = [(name, value) for name, value in headers if name.lower() not in replaced]
    out += [("Location", location), ("Cache-Control", "no-store"), ("Content-Length", "0")]
    out.extend(("Set-Cookie", cookie) for cookie in cookies)
    return PipedPage(out, b"", status=302)


def _whole(page: PipedPage, body: bytes) -> Tuple[bytes, Headers]:
    """A page read whole with its ``Content-Length`` (a page that went to no call as it was)."""
    if page._answer is None:
        return body, page.headers
    out = [(name, value) for name, value in page.headers if name.lower() != "content-length"]
    out.append(("Content-Length", str(len(body))))
    return body, out


def island_errors(report: str) -> str:
    """The islands of ``Mariner-Island-Errors``, ``app (id): error; …`` (the header as it came when it is not that
    JSON)."""
    try:
        islands = json.loads(report)
    except ValueError:
        return report
    if not isinstance(islands, list):
        return report
    return "; ".join(_described(island) for island in islands if isinstance(island, dict))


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
