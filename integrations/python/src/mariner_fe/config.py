"""The package's settings, from the environment with the Laravel package's names."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, replace
from typing import Mapping, Optional, Sequence, Tuple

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

_TRUE = {"1", "true", "on", "yes"}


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
    ignored, warned once), its ``timeout`` the deadline for the whole answer.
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

    @classmethod
    def from_env(cls, environ: Optional[Mapping[str, str]] = None, **overrides: object) -> "MarinerConfig":
        """The settings the environment gives (``os.environ`` by default), with ``overrides`` on top."""
        env = os.environ if environ is None else environ
        config = cls(
            url=env.get("MARINER_RENDER_URL", "").strip(),
            secret=env.get("MARINER_RENDER_SECRET", "").strip(),
            timeout=_seconds(env.get("MARINER_RENDER_TIMEOUT")),
            base=env.get("MARINER_BASE", "").strip(),
            stream=stream_mode(env.get("MARINER_STREAM")),
            proxy=env.get("MARINER_PROXY", "").strip().lower() in _TRUE,
            form=page_form(env.get("MARINER_PAGE_FORM")),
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
