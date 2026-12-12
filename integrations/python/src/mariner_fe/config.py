"""The package's settings, from the environment with the Laravel package's names."""

from __future__ import annotations

import logging
import os
import re
from dataclasses import dataclass, replace
from typing import Mapping, Optional, Sequence, Tuple, Union

#: The request headers sent along with the page by default (Laravel's `forward_headers`)
DEFAULT_FORWARD_HEADERS: Tuple[str, ...] = ("cookie", "mariner-release", "accept-language", "user-agent")
#: Seconds the page endpoint has to send the answer's first byte (the JSON form: the whole answer)
DEFAULT_TIMEOUT = 1.5

#: The stream modes (``MARINER_STREAM``, the Laravel package's names): the page whole, or streamed in one of two orders
STREAM_BUFFERED = "buffered"
STREAM_IN_ORDER = "in-order"
STREAM_ANY_ORDER = "any-order"

#: The page endpoint's forms (``MARINER_PAGE_FORM``): the pipe (the page as the body, the answer the page), or JSON
#: (the page in ``html``, the answer an object; buffered only)
FORM_PIPE = "pipe"
FORM_JSON = "json"

#: The buffers a Unix domain socket's connections get by default (``SO_RCVBUF``, ``SO_SNDBUF``): TCP's on macOS, where
#: a Unix domain socket has 8 KiB; a larger one the system gives (Linux: about 208 KiB) is left alone
DEFAULT_SOCKET_BUFFER = 128 * 1024
#: The smallest buffer size taken
MIN_SOCKET_BUFFER = 1024

_TRUE = {"1", "true", "on", "yes"}
# ``MARINER_RENDER_SOCKET_BUFFER``'s values leaving the system's buffers alone
_OFF = {"0", "off", "none", "false", "no"}
_SIZE = re.compile(r"(\d+)\s*(k|kb|kib|m|mb|mib)?")
_UNIT = {None: 1, "k": 1024, "kb": 1024, "kib": 1024, "m": 1024 * 1024, "mb": 1024 * 1024, "mib": 1024 * 1024}


@dataclass(frozen=True)
class MarinerConfig:
    """Where the render service is and what goes to it.

    ``url`` is the render endpoint (``…/_mariner/render``, ``MARINER_RENDER_URL``); the page endpoint is its
    sibling, the trailing ``/render`` replaced with ``/page``. Empty: nothing is rendered on the server, the
    islands mount in the browser. ``secret`` (``MARINER_RENDER_SECRET``) goes as ``Authorization: Bearer``,
    ``timeout`` (``MARINER_RENDER_TIMEOUT``) in seconds, until the answer's first byte, ``base`` (``MARINER_BASE``) is
    the page base of the apps' routes, ``stream`` (``MARINER_STREAM``, read by ``stream_mode``) how the answer comes:
    ``buffered`` (the page whole), ``in-order`` or ``any-order`` (streamed as Mariner writes it), ``proxy``
    (``MARINER_PROXY``) says Mariner is in front of every request (it renders the page itself). ``forward_cookies``:
    the cookies of the forwarded ``Cookie`` header (``None``: all of them). ``form`` (``MARINER_PAGE_FORM``, read by
    ``page_form``): ``pipe`` (the default) or ``json``, the endpoint's JSON form, buffered only (a streamed ``stream``
    ignored, warned once), its ``timeout`` the deadline for the whole answer. ``socket`` (``MARINER_RENDER_SOCKET``):
    the path of the Unix domain socket Mariner listens on (``sail serve --render --socket``); every call connects to it
    instead of ``url``'s host and port, in plain HTTP (an https ``url`` too), the ``Host`` header still ``url``'s, no
    proxy; empty: TCP. ``socket_buffer`` (``MARINER_RENDER_SOCKET_BUFFER``, read by ``buffer_size``): the receive
    and send buffers of each new connection to ``socket``, raised to it where the system's are lower (a larger one
    left alone); ``None`` the default, ``DEFAULT_SOCKET_BUFFER`` (128 KiB); ``0`` the system's left alone; else bytes,
    at least 1024 (the environment's text, ``256k`` or ``off``, taken too); TCP connections never touched.
    ``socket_buffer_size`` is the size in force. ``island_redirects`` (``MARINER_ISLAND_REDIRECTS``): a page whose
    island redirected while it rendered is a ``302`` to where it went, in place of the page (buffered pages only);
    off, the default, the page goes out and that island's app navigates in the browser. The last fields: the others
    keep their positions.
    """

    url: str = ""
    secret: str = ""
    timeout: float = DEFAULT_TIMEOUT
    base: str = ""
    stream: str = STREAM_BUFFERED
    proxy: bool = False
    forward_headers: Tuple[str, ...] = DEFAULT_FORWARD_HEADERS
    forward_cookies: Optional[Tuple[str, ...]] = None
    form: str = FORM_PIPE
    socket: str = ""
    socket_buffer: Union[int, str, None] = None
    island_redirects: bool = False

    def __post_init__(self) -> None:
        # Given directly: checked as the environment's value is (the text forms too), an int or None from here on
        if self.socket_buffer is not None and not _checked_size(self.socket_buffer):
            object.__setattr__(self, "socket_buffer", buffer_size(self.socket_buffer, "socket_buffer"))

    @classmethod
    def from_env(cls, environ: Optional[Mapping[str, str]] = None, **overrides: object) -> "MarinerConfig":
        """The settings the environment gives (``os.environ`` by default), with ``overrides`` on top."""
        env = os.environ if environ is None else environ
        if "socket_buffer" in overrides and overrides["socket_buffer"] is None:
            del overrides["socket_buffer"]  # None: not given (the environment's, else the default)
        config = cls(
            url=env.get("MARINER_RENDER_URL", "").strip(),
            secret=env.get("MARINER_RENDER_SECRET", "").strip(),
            timeout=_seconds(env.get("MARINER_RENDER_TIMEOUT")),
            base=env.get("MARINER_BASE", "").strip(),
            stream=stream_mode(env.get("MARINER_STREAM")),
            proxy=env.get("MARINER_PROXY", "").strip().lower() in _TRUE,
            form=page_form(env.get("MARINER_PAGE_FORM")),
            socket=env.get("MARINER_RENDER_SOCKET", "").strip(),
            # Given as a field, the environment's is not read (nor warned about)
            socket_buffer=None
            if "socket_buffer" in overrides
            else buffer_size(env.get("MARINER_RENDER_SOCKET_BUFFER"), "MARINER_RENDER_SOCKET_BUFFER"),
            island_redirects=env.get("MARINER_ISLAND_REDIRECTS", "").strip().lower() in _TRUE,
        )
        if "forward_headers" in overrides and overrides["forward_headers"] is not None:
            overrides["forward_headers"] = tuple(str(name).strip().lower() for name in overrides["forward_headers"])  # type: ignore[union-attr]
        if "forward_cookies" in overrides and overrides["forward_cookies"] is not None:
            overrides["forward_cookies"] = tuple(overrides["forward_cookies"])  # type: ignore[arg-type]
        return replace(config, **overrides) if overrides else config

    @property
    def page_url(self) -> Optional[str]:
        """The page endpoint: the render endpoint's trailing ``/render`` replaced with ``/page``; None when
        ``url`` is empty or does not end with ``/render``."""
        url = self.url.strip().rstrip("/")
        if not url.endswith("/render"):
            return None
        return url[: -len("render")] + "page"

    @property
    def socket_buffer_size(self) -> int:
        """The buffer size each new connection to ``socket`` gets, in bytes: ``socket_buffer``, else
        ``DEFAULT_SOCKET_BUFFER``; 0: the system's left alone."""
        size = self.socket_buffer
        return DEFAULT_SOCKET_BUFFER if size is None else int(size)


def _seconds(value: Optional[str]) -> float:
    try:
        seconds = float(value) if value not in (None, "") else DEFAULT_TIMEOUT
    except ValueError:
        return DEFAULT_TIMEOUT
    return seconds if seconds > 0 else DEFAULT_TIMEOUT


def stream_mode(value: Optional[str]) -> str:
    """``MARINER_STREAM`` as the Laravel package reads it: ``in-order``; ``any-order``, ``stream`` or a true value any
    order; anything else buffered."""
    text = (value or "").strip().lower()
    if text == STREAM_IN_ORDER:
        return STREAM_IN_ORDER
    if text in (STREAM_ANY_ORDER, "stream") or text in _TRUE:
        return STREAM_ANY_ORDER
    return STREAM_BUFFERED


def page_form(value: Optional[str]) -> str:
    """``MARINER_PAGE_FORM``: ``json`` the JSON form; ``pipe``, nothing or anything else the pipe (anything else
    warned)."""
    text = (value or "").strip().lower()
    if text == FORM_JSON:
        return FORM_JSON
    if text and text != FORM_PIPE:
        logging.getLogger("mariner_fe").warning(
            "Mariner: MARINER_PAGE_FORM=%s is neither pipe nor json; the pipe is used", (value or "").strip()
        )
    return FORM_PIPE


def buffer_size(value: Union[int, str, None], name: str = "MARINER_RENDER_SOCKET_BUFFER") -> Optional[int]:
    """``MARINER_RENDER_SOCKET_BUFFER`` (or the ``socket_buffer`` field, ``name``): None (unset or empty) the default;
    0 (``0``, ``off``, ``none``, ``false``, ``no``; any case) the system's buffers left alone; else the size in bytes,
    at least 1024: a whole number, or one with ``k`` or ``m`` (binary: ``128k`` is 131072; ``kb``, ``kib``, ``mb``,
    ``mib`` too). Anything else warned (logger ``mariner_fe``), then the default (None)."""
    if value is None:
        return None
    if _checked_size(value):
        return int(value)
    if isinstance(value, str):
        text = value.strip().lower()
        if not text:
            return None
        if text in _OFF:
            return 0
        match = _SIZE.fullmatch(text)
        if match:
            size = int(match.group(1)) * _UNIT[match.group(2)]
            if size >= MIN_SOCKET_BUFFER:
                return size
    logging.getLogger("mariner_fe").warning(
        "Mariner: %s=%s is not a buffer size (bytes, at least 1024, or with k or m), 0 or off; the default, %d bytes,"
        " is used",
        name,
        value.strip() if isinstance(value, str) else value,
        DEFAULT_SOCKET_BUFFER,
    )
    return None


def _checked_size(value: object) -> bool:
    """An int ``socket_buffer`` takes as it is: 0, or at least 1024."""
    return isinstance(value, int) and not isinstance(value, bool) and (value == 0 or value >= MIN_SOCKET_BUFFER)


def forwarded(headers: Mapping[str, str], names: Sequence[str], cookies: Optional[Sequence[str]]) -> dict:
    """The request headers that go with the page (names lower case): those ``names`` lists, the ``Cookie``
    header with only the cookies ``cookies`` names (all when it is None); empty values left out."""
    out = {}
    for name in names:
        name = name.strip().lower()
        value = headers.get(name)
        if not name or not value:
            continue
        if name == "cookie" and cookies is not None:
            kept = [pair.strip() for pair in value.split(";") if pair.split("=", 1)[0].strip() in cookies]
            value = "; ".join(kept)
            if not value:
                continue
        out[name] = value
    return out
