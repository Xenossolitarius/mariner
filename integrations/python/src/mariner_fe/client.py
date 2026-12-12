"""The page endpoint's client: the page piped through it (or posted in its JSON form) on a kept connection, standard
library only (``http.client``). The WSGI path's; the ASGI path's is in ``aio`` (an async client with the ``asgi``
extra, else this one in worker threads)."""

from __future__ import annotations

import functools
import http.client
import json
import logging
import socket
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Mapping, Optional, Tuple

from .config import STREAM_BUFFERED, MarinerConfig


class PageEndpointError(Exception):
    """The call failed: no URL, the network, the timeout, a status other than 200, an answer that is not a page (the
    JSON form: not JSON of the right shape), or an answer that broke off."""


#: The visitor's URL, absolute
URL_HEADER = "Mariner-Url"
#: The stream mode (``in-order``, ``any-order``; none: buffered)
STREAM_HEADER = "Mariner-Stream"
#: The page base of the apps' routes
BASE_HEADER = "Mariner-Base"
#: Before the page's own headers the answer depends on: ``Mariner-Page-Cache-Control``, ``-Content-Security-Policy``,
#: ``-Vary``
PAGE_HEADER_PREFIX = "Mariner-Page-"
#: The answer's islands that could not render here and were left to the browser (JSON, ``[{ app, id?, error }]``)
ISLAND_ERRORS_HEADER = "Mariner-Island-Errors"
#: Where an island redirected while it rendered (a buffered answer's): ``MarinerConfig.island_redirects``
ISLAND_REDIRECT_HEADER = "Mariner-Island-Redirect"

# The call's own headers, never the visitor's (Mariner leaves them out of what it forwards; so does every
# ``mariner-*`` header but ``mariner-release``)
CALL_HEADERS = frozenset(
    {
        "accept",
        "accept-encoding",
        "authorization",
        "connection",
        "content-length",
        "content-type",
        "expect",
        "host",
        "keep-alive",
        "proxy-authorization",
        "proxy-connection",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
    }
)

# The most read from the answer at once: what has come, up to this
PART_SIZE = 64 * 1024


def is_call_header(name: str) -> bool:
    """A name the call sets itself: a visitor's header of that name is not sent."""
    name = name.lower()
    return name in CALL_HEADERS or (name.startswith("mariner-") and name != "mariner-release")


@dataclass
class PageCall:
    """One page through the page endpoint: the page in UTF-8, the visitor's URL and forwarded headers (names lower
    case), the page's headers the answer depends on (``cache-control``, ``content-security-policy``, ``vary``), the
    page base, the stream mode."""

    page: bytes
    url: str
    headers: Mapping[str, str] = field(default_factory=dict)
    page_headers: Mapping[str, str] = field(default_factory=dict)
    base: str = ""
    stream: str = STREAM_BUFFERED


@dataclass
class PageAnswer:
    """What the page endpoint answered in its JSON form. ``redirect``: where an island redirected while it rendered, a
    path on the page's own origin or a URL (``None``: none did); ``html`` is the page all the same, that island left to
    the browser."""

    html: str
    cache_control: Optional[str] = None
    vary: Optional[str] = None
    cookies: List[str] = field(default_factory=list)
    islands: List[dict] = field(default_factory=list)
    rendered: bool = True
    redirect: Optional[str] = None


def parse_answer(body: bytes) -> PageAnswer:
    """The JSON form's answer, checked: ``html`` a string, ``headers`` an object of strings, ``cookies`` a list of
    strings, ``islands`` a list of objects."""
    try:
        data = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as error:
        raise PageEndpointError(f"the answer is not JSON ({error})") from None
    if not isinstance(data, dict) or not isinstance(data.get("html"), str):
        raise PageEndpointError("the answer has no html")
    headers = data.get("headers") or {}
    cookies = data.get("cookies") or []
    islands = data.get("islands") or []
    redirect = data.get("redirect")
    if not isinstance(headers, dict) or not all(isinstance(value, str) for value in headers.values()):
        raise PageEndpointError("the answer's headers are not an object of strings")
    if not isinstance(cookies, list) or not all(isinstance(cookie, str) for cookie in cookies):
        raise PageEndpointError("the answer's cookies are not a list of strings")
    if not isinstance(islands, list) or not all(isinstance(island, dict) for island in islands):
        raise PageEndpointError("the answer's islands are not a list of objects")
    return PageAnswer(
        html=data["html"],
        cache_control=headers.get("cache-control"),
        vary=headers.get("vary"),
        cookies=cookies,
        islands=islands,
        rendered=data.get("rendered") is not False,
        redirect=redirect if isinstance(redirect, str) and redirect else None,
    )


# A connection idle this long is not used again: Node (`sail serve`, `sail dev`) closes one after 5 s
IDLE_SECONDS = 4.0
# Idle connections kept per origin
KEPT_PER_ORIGIN = 16

# An origin: the URL's scheme, host and port, the Unix domain socket the calls go to ("": TCP to the host) and its
# connections' buffer size (0: the system's; always 0 for TCP)
_Origin = Tuple[str, str, int, str, int]

_buffers_warned = False


def raise_buffers(sock: Any, size: int) -> None:
    """A Unix domain socket's receive and send buffers (``SO_RCVBUF``, ``SO_SNDBUF``) raised to ``size`` bytes where
    they are lower; a larger one (Linux's default) left alone. A failure to read or set one is no failure: the socket
    keeps what it has, with one warning per process (logger ``mariner_fe``)."""
    global _buffers_warned
    for option in (socket.SO_RCVBUF, socket.SO_SNDBUF):
        try:
            if sock.getsockopt(socket.SOL_SOCKET, option) < size:
                sock.setsockopt(socket.SOL_SOCKET, option, size)
        except Exception as error:  # noqa: BLE001 - never a failed call (a size past a C int is a TypeError)
            if not _buffers_warned:
                _buffers_warned = True
                logging.getLogger("mariner_fe").warning(
                    "Mariner: the Unix domain socket's buffers could not be raised to %d bytes (%s); the system's are "
                    "used (MARINER_RENDER_SOCKET_BUFFER)",
                    size,
                    error,
                )


class UnixHTTPConnection(http.client.HTTPConnection):
    """``http.client``'s connection with its bytes on a Unix domain socket (``socket_path``): the request as to
    ``host`` and ``port`` (its ``Host`` header, the port left out when it is ``default_port``: the URL scheme's), plain
    HTTP. The timeout as ``HTTPConnection``'s: connecting and each wait for bytes. ``buffer_size``: the socket's
    buffers raised to it before it connects (``raise_buffers``; 0: the system's)."""

    def __init__(
        self, path: str, host: str, port: int, timeout: float, default_port: int = 80, buffer_size: int = 0
    ) -> None:
        super().__init__(host, port, timeout=timeout)
        self.default_port = default_port
        self.socket_path = path
        self.buffer_size = buffer_size

    def connect(self) -> None:
        family = getattr(socket, "AF_UNIX", None)
        if family is None:
            raise OSError("Unix domain sockets are not available here")
        sock = socket.socket(family, socket.SOCK_STREAM)
        try:
            sock.settimeout(self.timeout)
            if self.buffer_size:
                raise_buffers(sock, self.buffer_size)
            sock.connect(self.socket_path)
        except BaseException as error:
            sock.close()
            if isinstance(error, OSError) and error.errno is not None and not isinstance(error, TimeoutError):
                # The same error with the path: "[Errno 2] No such file or directory: '/run/mariner.sock'"
                raise OSError(error.errno, error.strerror, self.socket_path) from None
            raise
        self.sock = sock


def _origin(parts: urllib.parse.SplitResult, config: MarinerConfig) -> _Origin:
    port = parts.port or (443 if parts.scheme == "https" else 80)
    return (parts.scheme, parts.hostname or "", port, config.socket, config.socket_buffer_size if config.socket else 0)


def _connection(origin: _Origin, timeout: float) -> http.client.HTTPConnection:
    """A new connection to the origin: over its Unix domain socket when it has one (plain HTTP, an https URL too; its
    buffers raised to the origin's size), else TCP (TLS for https)."""
    scheme, host, port, path, buffer_size = origin
    if path:
        return UnixHTTPConnection(path, host, port, timeout, 443 if scheme == "https" else 80, buffer_size)
    if scheme == "https":
        return http.client.HTTPSConnection(host, port, timeout=timeout, context=ssl.create_default_context())
    return http.client.HTTPConnection(host, port, timeout=timeout)


class _Connections:
    """Kept connections per origin (a Unix domain socket's apart from the URL's host's), shared by every client in the
    process (threads: WSGI servers, the ASGI path's ``asyncio.to_thread``): a page view reuses one instead of
    connecting again."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._idle: Dict[_Origin, List[Tuple[http.client.HTTPConnection, float]]] = {}

    def take(self, origin: _Origin) -> Optional[http.client.HTTPConnection]:
        now = time.monotonic()
        stale = []
        found = None
        with self._lock:
            idle = self._idle.get(origin)
            while idle:
                connection, since = idle.pop()
                if now - since < IDLE_SECONDS:
                    found = connection
                    break
                stale.append(connection)
        for connection in stale:
            connection.close()
        return found

    def give(self, origin: _Origin, connection: http.client.HTTPConnection) -> None:
        with self._lock:
            idle = self._idle.setdefault(origin, [])
            if len(idle) < KEPT_PER_ORIGIN:
                idle.append((connection, time.monotonic()))
                return
        connection.close()


_CONNECTIONS = _Connections()

# What a kept connection the server closed while it idled raises when it is used again: no byte of the answer came
_CLOSED = (http.client.RemoteDisconnected, ConnectionResetError, BrokenPipeError, ConnectionAbortedError)
# What reading an answer that broke off raises
_BROKEN = (http.client.HTTPException, OSError, ValueError)


@functools.lru_cache(maxsize=64)
def proxy_for(scheme: str, host: str) -> Optional[str]:
    """The proxy from the environment (or the system's) that applies to the URL, as ``urllib`` finds it (read once per
    scheme and host, as ``urllib``'s own opener does); None when there is none."""
    proxy = urllib.request.getproxies().get(scheme)
    return proxy if proxy and not urllib.request.proxy_bypass(host) else None


def _proxied(scheme: str, host: str) -> bool:
    """A proxy applies to the URL: the call goes through ``urllib``, as before."""
    return proxy_for(scheme, host) is not None


@functools.lru_cache(maxsize=1)
def _opener() -> urllib.request.OpenerDirector:
    """``urllib``'s opener without its ``User-Agent``: the call's headers are the visitor's."""
    opener = urllib.request.build_opener()
    opener.addheaders = []
    return opener


def page_endpoint(config: MarinerConfig) -> Tuple[str, urllib.parse.SplitResult]:
    """The page endpoint's URL (the render URL's sibling) and its parts; a ``PageEndpointError`` when there is none or
    it is not an http or https URL."""
    url = config.page_url
    if not url:
        raise PageEndpointError(
            "MARINER_RENDER_URL is not set" if not config.url else "MARINER_RENDER_URL does not end with /render"
        )
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise PageEndpointError(f"the page endpoint did not answer (not an http or https URL: {url})")
    return url, parts


def pipe_headers(call: PageCall, secret: str) -> Dict[str, str]:
    """The pipe's headers: the visitor's (a call header's name skipped), ``Mariner-Page-*``, ``Content-Type``,
    ``Mariner-Url``, ``Mariner-Base``, ``Mariner-Stream`` when streamed, ``Authorization: Bearer`` with a secret."""
    headers: Dict[str, str] = {}
    for name, value in call.headers.items():
        if value and not is_call_header(name):
            headers[name] = value
    for name, value in call.page_headers.items():
        if value:
            headers[PAGE_HEADER_PREFIX + name] = value
    headers["Content-Type"] = "text/html; charset=utf-8"
    headers[URL_HEADER] = call.url
    if call.base:
        headers[BASE_HEADER] = call.base
    if call.stream and call.stream != STREAM_BUFFERED:
        headers[STREAM_HEADER] = call.stream
    if secret:
        headers["Authorization"] = f"Bearer {secret}"
    return headers


class PipedAnswer:
    """The page endpoint's answer to a pipe: a ``200`` page, its ``headers`` (``(name, value)`` pairs, ``Set-Cookie``
    once per cookie), ``length`` (``Content-Length``; None when streamed), the page read part by part (``read``) as it
    arrives. ``close`` gives the connection back when the answer was read to its end, else closes it."""

    def __init__(self, response: http.client.HTTPResponse, release: Callable[[bool], None]) -> None:
        self._response = response
        self._release = release
        self._broken = False
        self._released = False
        self.headers: List[Tuple[str, str]] = response.getheaders()
        self.length: Optional[int] = None if response.chunked else response.length

    @property
    def done(self) -> bool:
        """Read to its end: the next ``read`` gives ``b""`` without waiting."""
        return self._response.isclosed() and not self._broken

    def read(self) -> bytes:
        """The answer's next part as it arrives (``b""`` at its end); a ``PageEndpointError`` when it broke off."""
        response = self._response
        if self._broken:
            raise PageEndpointError("the answer broke off")
        try:
            part = response.read1(PART_SIZE)
        except _BROKEN as error:
            self._broken = True
            raise PageEndpointError(f"the answer broke off ({error or type(error).__name__})") from None
        if not part and response.length:
            # Its Content-Length said more
            self._broken = True
            raise PageEndpointError(f"the answer broke off ({response.length} bytes short)")
        return part

    def close(self) -> None:
        if self._released:
            return
        self._released = True
        reusable = self.done and not self._response.will_close
        if not reusable:
            self._response.close()
        self._release(reusable)


def first_part(answer: PipedAnswer) -> bytes:
    """The answer's first part: a break-off before it or an empty answer a failure (the answer closed)."""
    try:
        first = answer.read()
    except PageEndpointError as error:
        answer.close()
        raise PageEndpointError(f"the answer broke off before its first byte ({error})") from None
    if not first:
        answer.close()
        raise PageEndpointError("the answer is empty")
    return first


class PageClient:
    """Pipes a page through Mariner's page endpoint (``POST /{rootBase}/_mariner/page``, ``Content-Type: text/html``):
    the page as the body, its metadata as headers, the answer the page itself; or posts it in the endpoint's JSON form
    (``post``). With ``socket`` each call goes on a connection to that Unix domain socket (``UnixHTTPConnection``,
    kept apart from the URL's host's), never through a proxy."""

    def __init__(self, config: MarinerConfig) -> None:
        self.config = config

    def pipe(self, call: PageCall) -> PipedAnswer:
        """The call, on a kept connection when the process has one for the endpoint's origin, with the configured
        timeout until the answer's headers (connecting and each wait for bytes, as ``http.client`` counts it), none
        after them (Mariner bounds its renders); the answer to read (and close)."""
        url, parts = page_endpoint(self.config)
        headers = pipe_headers(call, self.config.secret)
        if not self.config.socket and _proxied(parts.scheme, parts.hostname or ""):
            response, release = self._through_urllib(url, call.page, headers)
        else:
            response, release = self._kept(parts, call.page, headers)
        if response.status != 200:
            body = _bounded(response)
            release(False)
            raise PageEndpointError(f"the page endpoint answered {response.status}{error_of(body)}")
        content_type = response.getheader("Content-Type") or ""
        if not content_type.strip().lower().startswith("text/html"):
            response.close()
            release(False)
            raise PageEndpointError(f"the answer is not a page (Content-Type: {content_type or 'none'})")
        return PipedAnswer(response, release)

    def _kept(
        self, parts: urllib.parse.SplitResult, body: bytes, headers: Dict[str, str]
    ) -> Tuple[http.client.HTTPResponse, Callable[[bool], None]]:
        origin = _origin(parts, self.config)
        target = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
        timeout = self.config.timeout
        connection = _CONNECTIONS.take(origin)
        while True:
            reused = connection is not None
            if connection is None:
                connection = _connection(origin, timeout)
            else:
                connection.timeout = timeout
                if connection.sock is not None:
                    connection.sock.settimeout(timeout)
            try:
                connection.request("POST", target, body=body, headers=headers)
                sock = connection.sock
                response = connection.getresponse()
            except _CLOSED as error:
                connection.close()
                if reused:
                    # The server closed it while it idled: once more, on a new connection
                    connection = None
                    continue
                raise PageEndpointError(f"the page endpoint did not answer ({error})") from None
            except (OSError, http.client.HTTPException, ValueError) as error:
                connection.close()
                raise _did_not_answer(error, timeout) from None
            if sock is not None:
                # The first byte came: the rest as long as it takes
                sock.settimeout(None)
            kept = connection

            def release(reusable: bool) -> None:
                if reusable:
                    _CONNECTIONS.give(origin, kept)
                else:
                    kept.close()

            return response, release

    def _through_urllib(
        self, url: str, body: bytes, headers: Dict[str, str]
    ) -> Tuple[http.client.HTTPResponse, Callable[[bool], None]]:
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            response = _opener().open(request, timeout=self.config.timeout)
        except urllib.error.HTTPError as error:
            try:
                answer = error.read(64 * 1024)
            except _BROKEN:
                answer = b""
            finally:
                error.close()
            raise PageEndpointError(f"the page endpoint answered {error.code}{error_of(answer)}") from None
        except (urllib.error.URLError, OSError, ValueError) as error:
            raise _did_not_answer(getattr(error, "reason", error), self.config.timeout) from None
        sock = getattr(getattr(response.fp, "raw", None), "_sock", None)
        if sock is not None:
            sock.settimeout(None)
        return response, lambda reusable: response.close()

    # The JSON form: the page in ``html``, the answer an object read whole

    def post(self, payload: Any) -> PageAnswer:
        """One call in the JSON form with the configured timeout (connecting and each wait for bytes, as
        ``http.client`` counts it, the answer's body too), on a kept connection when the process has one for the
        endpoint's origin."""
        url, parts = page_endpoint(self.config)
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.config.secret:
            headers["Authorization"] = f"Bearer {self.config.secret}"
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if not self.config.socket and _proxied(parts.scheme, parts.hostname or ""):
            status, answer = self._through_urllib_json(url, body, headers)
        else:
            status, answer = self._kept_json(parts, body, headers)
        if status != 200:
            raise PageEndpointError(f"the page endpoint answered {status}{error_of(answer)}")
        return parse_answer(answer)

    def _kept_json(self, parts: urllib.parse.SplitResult, body: bytes, headers: Dict[str, str]) -> Tuple[int, bytes]:
        origin = _origin(parts, self.config)
        target = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
        timeout = self.config.timeout
        connection = _CONNECTIONS.take(origin)
        while True:
            reused = connection is not None
            if connection is None:
                connection = _connection(origin, timeout)
            else:
                connection.timeout = timeout
                if connection.sock is not None:
                    connection.sock.settimeout(timeout)
            try:
                connection.request("POST", target, body=body, headers=headers)
                response = connection.getresponse()
                status, answer = response.status, response.read()
            except _CLOSED as error:
                connection.close()
                if reused:
                    # The server closed it while it idled: once more, on a new connection
                    connection = None
                    continue
                raise PageEndpointError(f"the page endpoint did not answer ({error})") from None
            except (OSError, http.client.HTTPException, ValueError) as error:
                connection.close()
                raise PageEndpointError(f"the page endpoint did not answer ({error})") from None
            if response.will_close:
                connection.close()
            else:
                _CONNECTIONS.give(origin, connection)
            return status, answer

    def _through_urllib_json(self, url: str, body: bytes, headers: Dict[str, str]) -> Tuple[int, bytes]:
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=self.config.timeout) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()
        except (urllib.error.URLError, OSError, ValueError) as error:
            reason = getattr(error, "reason", error)
            raise PageEndpointError(f"the page endpoint did not answer ({reason})") from None


def _did_not_answer(error: object, timeout: float) -> PageEndpointError:
    if isinstance(error, TimeoutError):
        return PageEndpointError(f"the page endpoint did not answer within {timeout} s")
    return PageEndpointError(f"the page endpoint did not answer ({error})")


def _bounded(response: http.client.HTTPResponse) -> bytes:
    """An error answer's first 64 KiB."""
    try:
        return response.read(64 * 1024)
    except _BROKEN:
        return b""
    finally:
        response.close()


def error_of(body: bytes) -> str:
    """``: {error}`` from an error answer's JSON (nothing when it has none)."""
    try:
        error = json.loads(body.decode("utf-8")).get("error")
    except (UnicodeDecodeError, ValueError, AttributeError):
        return ""
    return f": {error}" if isinstance(error, str) and error else ""
