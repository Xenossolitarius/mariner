"""The page endpoint's client on the ASGI path: the call and each part of the answer awaited on the event loop.

With the ``asgi`` extra (``pip install 'mariner-fe[asgi]'``) aiohttp makes the call on kept connections, one pool per
event loop (``AiohttpPageClient``); without it the WSGI path's ``http.client`` client runs in worker threads
(``ThreadPageClient``), as before the extra, with one warning per process.
"""

from __future__ import annotations

import asyncio
import functools
import json
import logging
import ssl
import threading
from typing import Any, AsyncIterator, Awaitable, Callable, Dict, List, Optional, Tuple

from . import client as _client
from .client import (
    PageAnswer,
    PageCall,
    PageClient,
    PageEndpointError,
    PipedAnswer,
    error_of,
    first_part,
    page_endpoint,
    parse_answer,
    pipe_headers,
    proxy_for,
)
from .config import MarinerConfig


class AsyncPipedAnswer:
    """The page endpoint's answer to a pipe on the ASGI path: a ``200`` page, its ``headers`` (``(name, value)``
    pairs, ``Set-Cookie`` once per cookie), ``length`` (``Content-Length``; None when streamed), the page read part by
    part (``read``, awaited) as it arrives. ``aclose`` gives the connection back when the answer was read to its end,
    else closes it; ``close`` does the same without waiting."""

    headers: List[Tuple[str, str]]
    length: Optional[int]

    @property
    def done(self) -> bool:
        """Read to its end: the next ``read`` gives ``b""`` without waiting."""
        raise NotImplementedError

    async def read(self) -> bytes:
        """The answer's next part as it arrives (``b""`` at its end); a ``PageEndpointError`` when it broke off."""
        raise NotImplementedError

    async def aclose(self) -> None:
        raise NotImplementedError

    def close(self) -> None:
        raise NotImplementedError


class AsyncPageClient:
    """The page endpoint's client on the ASGI path (``MarinerPages.pipe_async``): ``pipe`` makes the call and reads
    the answer's first part within the configured timeout (nothing bounds the rest: Mariner bounds its renders),
    ``post`` makes a call in the JSON form within it (the whole call)."""

    #: What makes the call: ``aiohttp`` or ``threads``
    kind = ""

    def __init__(self, config: MarinerConfig) -> None:
        self.config = config

    async def pipe(self, call: PageCall) -> Tuple[AsyncPipedAnswer, bytes]:
        raise NotImplementedError

    async def post(self, payload: Any) -> PageAnswer:
        raise NotImplementedError

    def _late(self) -> PageEndpointError:
        return PageEndpointError(f"the page endpoint did not answer within {self.config.timeout} s")


# The thread path: the WSGI path's client in worker threads


class ThreadPageClient(AsyncPageClient):
    """The WSGI path's client (``PageClient``, ``http.client``) in worker threads: the call and the answer's first
    part in one thread within the timeout (past it, the late answer closed when its thread ends), each later wait for
    the answer in a thread (``asyncio.to_thread``)."""

    kind = "threads"

    def __init__(self, config: MarinerConfig, client: Optional[PageClient] = None) -> None:
        super().__init__(config)
        self.client = client or PageClient(config)

    async def pipe(self, call: PageCall) -> Tuple[AsyncPipedAnswer, bytes]:
        future = asyncio.ensure_future(asyncio.to_thread(self._opened, call))
        try:
            done, _ = await asyncio.wait({future}, timeout=self.config.timeout)
        except asyncio.CancelledError:
            future.add_done_callback(_close_late)
            raise
        if not done:
            future.add_done_callback(_close_late)
            raise self._late()
        answer, first = future.result()
        return _Threaded(answer), first

    def _opened(self, call: PageCall) -> Tuple[PipedAnswer, bytes]:
        answer = self.client.pipe(call)
        return answer, first_part(answer)

    async def post(self, payload: Any) -> PageAnswer:
        try:
            return await asyncio.wait_for(asyncio.to_thread(self.client.post, payload), self.config.timeout)
        except asyncio.TimeoutError:
            raise self._late() from None


def _close_late(future: "asyncio.Future[Tuple[PipedAnswer, bytes]]") -> None:
    if not future.cancelled() and future.exception() is None:
        future.result()[0].close()


class _Threaded(AsyncPipedAnswer):
    """A ``PipedAnswer`` read in worker threads: a wait for the answer in a thread, none when it is done."""

    def __init__(self, answer: PipedAnswer) -> None:
        self._answer = answer
        self.headers = answer.headers
        self.length = answer.length

    @property
    def done(self) -> bool:
        return self._answer.done

    async def read(self) -> bytes:
        if self._answer.done:
            return self._answer.read()
        return await asyncio.to_thread(self._answer.read)

    async def aclose(self) -> None:
        self._answer.close()

    def close(self) -> None:
        self._answer.close()


# One client per event loop (aiohttp's session: its pool of kept connections)


class _Kept:
    """A loop's client and what closes it with the loop (``keeper``)."""

    __slots__ = ("loop", "value", "keeper", "closed")

    def __init__(self, loop: asyncio.AbstractEventLoop, value: Any) -> None:
        self.loop = loop
        self.value = value
        self.keeper: Any = None
        self.closed = False


class _PerLoop:
    """A client per event loop (an HTTP client is bound to the loop it first ran on: uvicorn's workers and tests start
    loops of their own), made on the loop's first call.

    It closes with its loop: an async generator started on the loop (its ``keeper``), which the loop's shutdown
    (``asyncio.run``, ``asyncio.Runner``: ``shutdown_asyncgens``, before the loop closes) closes, awaiting ``aclose``.
    A loop's entry holds the loop itself, so its id names no other loop while the entry is there; the entries of
    closed loops are dropped when another loop makes one (a loop closed without that shutdown: ``abort``, which must
    not wait)."""

    def __init__(
        self, make: Callable[[], Any], aclose: Callable[[Any], Awaitable[None]], abort: Callable[[Any], None]
    ) -> None:
        self._make = make
        self._aclose = aclose
        self._abort = abort
        self._lock = threading.Lock()
        self._loops: Dict[int, _Kept] = {}

    def get(self) -> Any:
        loop = asyncio.get_running_loop()
        kept = self._loops.get(id(loop))
        if kept is not None and kept.loop is loop and not kept.closed:
            return kept.value
        kept = _Kept(loop, self._make())
        kept.keeper = self._keeper(kept)
        _step(kept.keeper.asend(None))
        with self._lock:
            ended = [key for key, other in self._loops.items() if other.loop.is_closed()]
            dropped = [self._loops.pop(key) for key in ended]
            self._loops[id(loop)] = kept
        for other in dropped:
            _step(other.keeper.aclose())
        return kept.value

    async def _keeper(self, kept: _Kept) -> AsyncIterator[None]:
        try:
            yield
        finally:
            kept.closed = True
            if kept.loop.is_closed():
                self._abort(kept.value)
            else:
                await self._aclose(kept.value)


def _step(awaitable: Any) -> None:
    """A keeper's step that does not wait: to its ``yield`` (the loop's hooks note it), or through its end."""
    try:
        awaitable.send(None)
    except (StopIteration, StopAsyncIteration, RuntimeError):
        pass


@functools.lru_cache(maxsize=1)
def _tls() -> ssl.SSLContext:
    """The system's trust store, as the WSGI path's ``ssl.create_default_context()``."""
    return ssl.create_default_context()


# aiohttp: the ``asgi`` extra


class _Endpoint:
    """The page endpoint's URL, checked, its proxy (none over a Unix domain socket), the URL as aiohttp takes it and
    the sessions the calls go through (the socket's, else TCP's; made once)."""

    __slots__ = ("url", "proxy", "parsed", "sessions")

    def __init__(self, config: MarinerConfig) -> None:
        import yarl

        self.url, parts = page_endpoint(config)
        self.proxy = None if config.socket else proxy_for(parts.scheme, parts.hostname or "")
        self.parsed = yarl.URL(self.url)
        self.sessions = _unix_sessions(config.socket, config.socket_buffer_size) if config.socket else _SESSIONS


class AiohttpPageClient(AsyncPageClient):
    """The call through aiohttp's ``ClientSession``: one per event loop, its connector keeping idle connections for
    ``IDLE_SECONDS``; no timeout of its own (the call's deadline is asyncio's), no redirects, no cookies kept, no
    ``User-Agent`` of its own, ``Accept-Encoding: identity`` (the page as it is), the system's trust store, the
    environment's or the system's proxy (``proxy_for``, as the WSGI path). With ``socket``: a session per event loop,
    socket path and buffer size over aiohttp's ``UnixConnector`` (each new connection's buffers raised:
    ``_unix_connector``), no proxy."""

    kind = "aiohttp"

    def __init__(self, config: MarinerConfig) -> None:
        super().__init__(config)
        import aiohttp

        self._aiohttp = aiohttp
        self._retried = (aiohttp.ServerDisconnectedError, aiohttp.ClientOSError)
        self._endpoint: Optional[_Endpoint] = None

    def _where(self) -> _Endpoint:
        if self._endpoint is None:
            self._endpoint = _Endpoint(self.config)
        return self._endpoint

    async def pipe(self, call: PageCall) -> Tuple[AsyncPipedAnswer, bytes]:
        endpoint = self._where()
        headers = pipe_headers(call, self.config.secret)
        headers["Accept-Encoding"] = "identity"
        try:
            return await asyncio.wait_for(self._opened(endpoint, call.page, headers), self.config.timeout)
        except asyncio.TimeoutError:
            raise self._late() from None

    async def _opened(
        self, endpoint: _Endpoint, body: bytes, headers: Dict[str, str]
    ) -> Tuple[AsyncPipedAnswer, bytes]:
        answer = await self._answer(endpoint, body, headers)
        try:
            return answer, await first_part_async(answer)
        except BaseException:
            # Past the timeout (cancelled) before the first part: the answer closed without waiting
            answer.close()
            raise

    async def post(self, payload: Any) -> PageAnswer:
        endpoint = self._where()
        headers = {"Content-Type": "application/json", "Accept": "application/json", "Accept-Encoding": "identity"}
        if self.config.secret:
            headers["Authorization"] = f"Bearer {self.config.secret}"
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        try:
            status, answer = await asyncio.wait_for(self._posted(endpoint, body, headers), self.config.timeout)
        except asyncio.TimeoutError:
            raise self._late() from None
        if status != 200:
            raise PageEndpointError(f"the page endpoint answered {status}{error_of(answer)}")
        return parse_answer(answer)

    async def _response(self, endpoint: _Endpoint, body: bytes, headers: Dict[str, str]) -> Any:
        aiohttp = self._aiohttp
        session = endpoint.sessions.get()
        retried = False
        while True:
            try:
                return await session.post(
                    endpoint.parsed, data=body, headers=headers, proxy=endpoint.proxy, allow_redirects=False
                )
            except self._retried as error:
                if retried:
                    raise PageEndpointError(f"the page endpoint did not answer ({error})") from None
                # The server closed a kept connection while it idled: once more, on a new connection
                retried = True
            except (aiohttp.ClientError, OSError) as error:
                raise PageEndpointError(f"the page endpoint did not answer ({error or type(error).__name__})") from None

    async def _answer(self, endpoint: _Endpoint, body: bytes, headers: Dict[str, str]) -> AsyncPipedAnswer:
        response = await self._response(endpoint, body, headers)
        if response.status != 200:
            try:
                answer = await response.content.read(64 * 1024)
            except Exception:  # noqa: BLE001 - the status says enough
                answer = b""
            finally:
                response.close()
            raise PageEndpointError(f"the page endpoint answered {response.status}{error_of(answer)}")
        content_type = response.headers.get("Content-Type") or ""
        if not content_type.strip().lower().startswith("text/html"):
            response.close()
            raise PageEndpointError(f"the answer is not a page (Content-Type: {content_type or 'none'})")
        return _AiohttpAnswer(response, self._aiohttp)

    async def _posted(self, endpoint: _Endpoint, body: bytes, headers: Dict[str, str]) -> Tuple[int, bytes]:
        response = await self._response(endpoint, body, headers)
        try:
            answer = await response.read()
        except (self._aiohttp.ClientError, OSError) as error:
            response.close()
            raise PageEndpointError(f"the page endpoint did not answer ({error})") from None
        response.release()
        return response.status, answer


async def first_part_async(answer: AsyncPipedAnswer) -> bytes:
    """The answer's first part: a break-off before it or an empty answer a failure (the answer closed)."""
    try:
        first = await answer.read()
    except PageEndpointError as error:
        await answer.aclose()
        raise PageEndpointError(f"the answer broke off before its first byte ({error})") from None
    if not first:
        await answer.aclose()
        raise PageEndpointError("the answer is empty")
    return first


@functools.lru_cache(maxsize=1)
def _unix_connector() -> Any:
    """aiohttp's ``UnixConnector`` with each new connection's buffers raised to ``buffer_size`` (``raise_buffers``)
    right after it connects, before the request's first byte. aiohttp has no socket factory for a Unix domain socket
    (``TCPConnector``'s ``socket_factory`` only): the hook is the connector's connection creation, aiohttp's own made
    first (its errors, its timeout), then its transport's socket (asyncio's ``get_extra_info("socket")``)."""
    import aiohttp

    class BufferedUnixConnector(aiohttp.UnixConnector):
        def __init__(self, path: str, buffer_size: int, **options: Any) -> None:
            super().__init__(path=path, **options)
            self.buffer_size = buffer_size

        async def _create_connection(self, *args: Any, **kwargs: Any) -> Any:
            protocol = await super()._create_connection(*args, **kwargs)
            transport = getattr(protocol, "transport", None)
            sock = transport.get_extra_info("socket") if transport is not None else None
            if sock is not None:
                _client.raise_buffers(sock, self.buffer_size)
            return protocol

    return BufferedUnixConnector


def _session(path: str = "", buffer_size: int = 0) -> Any:
    """A loop's session: TCP (the system's trust store for https), or the Unix domain socket at ``path`` (plain HTTP,
    an https URL too: aiohttp's ``UnixConnector`` has no TLS; each new connection's buffers raised to ``buffer_size``,
    0: the system's); no proxy from the environment either way."""
    import aiohttp

    if not path:
        connector = aiohttp.TCPConnector(limit=0, keepalive_timeout=_client.IDLE_SECONDS, ssl=_tls())
    elif buffer_size:
        connector = _unix_connector()(path, buffer_size, limit=0, keepalive_timeout=_client.IDLE_SECONDS)
    else:
        connector = aiohttp.UnixConnector(path=path, limit=0, keepalive_timeout=_client.IDLE_SECONDS)
    return aiohttp.ClientSession(
        connector=connector,
        cookie_jar=aiohttp.DummyCookieJar(),  # Mariner's cookies are the visitor's: none kept
        timeout=aiohttp.ClientTimeout(total=None, connect=None, sock_connect=None, sock_read=None),
        auto_decompress=False,
        trust_env=False,
        skip_auto_headers=("User-Agent", "Accept"),
    )


async def _close_session(session: Any) -> None:
    await session.close()


def _drop_session(session: Any) -> None:
    """A loop closed without its shutdown: the session's connector marked closed (its ``_close`` does only that once
    the loop is closed), so collecting it logs no "Unclosed client session"."""
    connector = session.connector
    if connector is not None:
        try:
            connector._close()  # noqa: SLF001
        except Exception:  # noqa: BLE001 - another aiohttp: at most its warning when collected
            pass


_SESSIONS = _PerLoop(_session, _close_session, _drop_session)

# A Unix domain socket's sessions, per path and buffer size: each loop's pool of connections to it, closed with the
# loop as TCP's
_UNIX_SESSIONS: Dict[Tuple[str, int], _PerLoop] = {}
_UNIX_LOCK = threading.Lock()


def _unix_sessions(path: str, buffer_size: int = 0) -> _PerLoop:
    key = (path, buffer_size)
    with _UNIX_LOCK:
        sessions = _UNIX_SESSIONS.get(key)
        if sessions is None:
            sessions = _UNIX_SESSIONS[key] = _PerLoop(
                functools.partial(_session, path, buffer_size), _close_session, _drop_session
            )
        return sessions


def _length_of(headers: Any) -> Optional[int]:
    """``Content-Length`` when the answer is not chunked (None: streamed, or read until the connection closes)."""
    if "chunked" in (headers.get("transfer-encoding") or "").lower():
        return None
    length = headers.get("content-length")
    try:
        return int(length) if length is not None else None
    except ValueError:
        return None


class _AiohttpAnswer(AsyncPipedAnswer):
    def __init__(self, response: Any, aiohttp: Any) -> None:
        self._response = response
        self._aiohttp = aiohttp
        self._broken = False
        self._closed = False
        self.headers = [(name.decode("latin-1"), value.decode("latin-1")) for name, value in response.raw_headers]
        self.length = _length_of(response.headers)

    @property
    def done(self) -> bool:
        return not self._broken and self._response.content.at_eof()

    async def read(self) -> bytes:
        if self._broken:
            raise PageEndpointError("the answer broke off")
        try:
            return await self._response.content.readany()
        except (self._aiohttp.ClientError, OSError) as error:
            self._broken = True
            raise PageEndpointError(f"the answer broke off ({error or type(error).__name__})") from None

    async def aclose(self) -> None:
        self.close()

    def close(self) -> None:
        """The connection back to the pool when the answer was read to its end, else closed."""
        if self._closed:
            return
        self._closed = True
        if self.done:
            self._response.release()
        else:
            self._response.close()


# The default


_WARNED = False


def default_client(config: MarinerConfig, logger: Optional[logging.Logger] = None) -> AsyncPageClient:
    """The ASGI path's client: aiohttp's when the ``asgi`` extra is installed, else the WSGI path's in worker threads
    (one warning per process: the extra halves what a streamed page costs the event loop)."""
    try:
        return AiohttpPageClient(config)
    except Exception as error:  # noqa: BLE001 - not installed (or broken): the thread path, never a failure
        global _WARNED
        if not _WARNED:
            _WARNED = True
            (logger or logging.getLogger("mariner_fe")).warning(
                "Mariner: aiohttp is not installed (%s); the ASGI middleware calls the page endpoint in worker "
                "threads. pip install 'mariner-fe[asgi]'",
                error,
            )
        return ThreadPageClient(config)


__all__ = ["AiohttpPageClient", "AsyncPageClient", "AsyncPipedAnswer", "ThreadPageClient", "default_client"]
