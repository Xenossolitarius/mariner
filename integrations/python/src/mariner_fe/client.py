"""The page endpoint's client: one POST on a kept connection, standard library only (``http.client``)."""

from __future__ import annotations

import functools
import http.client
import json
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from .config import MarinerConfig


class PageEndpointError(Exception):
    """The call failed: no URL, the network, the timeout, a status other than 200, an answer that is not one."""


@dataclass
class PageAnswer:
    """What the page endpoint answered."""

    html: str
    cache_control: Optional[str] = None
    vary: Optional[str] = None
    cookies: List[str] = field(default_factory=list)
    islands: List[dict] = field(default_factory=list)
    rendered: bool = True


def parse_answer(body: bytes) -> PageAnswer:
    """The answer's JSON, checked: ``html`` a string, ``headers`` an object of strings, ``cookies`` a list of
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
    )


# A connection idle this long is not used again: Node (`sail serve`, `sail dev`) closes one after 5 s
IDLE_SECONDS = 4.0
# Idle connections kept per origin
KEPT_PER_ORIGIN = 16

_Origin = Tuple[str, str, int]


class _Connections:
    """Kept connections per origin, shared by every client in the process (threads: WSGI servers, the ASGI path's
    ``asyncio.to_thread``): a page view reuses one instead of connecting again."""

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


@functools.lru_cache(maxsize=64)
def _proxied(scheme: str, host: str) -> bool:
    """A proxy from the environment (or the system's) applies to the URL: the call goes through ``urllib``, as before
    (read once per process, as ``urllib``'s own opener does)."""
    return scheme in urllib.request.getproxies() and not urllib.request.proxy_bypass(host)


class PageClient:
    """Posts a page to Mariner's page endpoint (``POST /{rootBase}/_mariner/page``)."""

    def __init__(self, config: MarinerConfig) -> None:
        self.config = config

    def post(self, payload: Any) -> PageAnswer:
        """One call with the configured timeout (connecting and each wait for bytes, as ``http.client`` counts it), on
        a kept connection when the process has one for the endpoint's origin."""
        url = self.config.page_url
        if not url:
            raise PageEndpointError(
                "MARINER_RENDER_URL is not set" if not self.config.url else "MARINER_RENDER_URL does not end with /render"
            )
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.config.secret:
            headers["Authorization"] = f"Bearer {self.config.secret}"
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        parts = urllib.parse.urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise PageEndpointError(f"the page endpoint did not answer (not an http or https URL: {url})")
        if _proxied(parts.scheme, parts.hostname):
            status, answer = self._through_urllib(url, body, headers)
        else:
            status, answer = self._kept(parts, body, headers)
        if status != 200:
            raise PageEndpointError(f"the page endpoint answered {status}{_error_of(answer)}")
        return parse_answer(answer)

    def _kept(self, parts: urllib.parse.SplitResult, body: bytes, headers: Dict[str, str]) -> Tuple[int, bytes]:
        secure = parts.scheme == "https"
        origin = (parts.scheme, parts.hostname or "", parts.port or (443 if secure else 80))
        target = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
        timeout = self.config.timeout
        connection = _CONNECTIONS.take(origin)
        while True:
            reused = connection is not None
            if connection is None:
                connection = (
                    http.client.HTTPSConnection(origin[1], origin[2], timeout=timeout, context=ssl.create_default_context())
                    if secure
                    else http.client.HTTPConnection(origin[1], origin[2], timeout=timeout)
                )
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

    def _through_urllib(self, url: str, body: bytes, headers: Dict[str, str]) -> Tuple[int, bytes]:
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=self.config.timeout) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()
        except (urllib.error.URLError, OSError, ValueError) as error:
            reason = getattr(error, "reason", error)
            raise PageEndpointError(f"the page endpoint did not answer ({reason})") from None


def _error_of(body: bytes) -> str:
    try:
        error = json.loads(body.decode("utf-8")).get("error")
    except (UnicodeDecodeError, ValueError, AttributeError):
        return ""
    return f": {error}" if isinstance(error, str) and error else ""
