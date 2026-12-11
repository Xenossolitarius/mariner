"""The package's settings, from the environment with the Laravel package's names."""

from __future__ import annotations

import os
from dataclasses import dataclass, replace
from typing import Mapping, Optional, Sequence, Tuple

#: The request headers sent along with the page by default (Laravel's `forward_headers`)
DEFAULT_FORWARD_HEADERS: Tuple[str, ...] = ("cookie", "mariner-release", "accept-language", "user-agent")
#: Seconds the page endpoint has to answer
DEFAULT_TIMEOUT = 1.5

_TRUE = {"1", "true", "on", "yes"}


@dataclass(frozen=True)
class MarinerConfig:
    """Where the render service is and what goes to it.

    ``url`` is the render endpoint (``…/_mariner/render``, ``MARINER_RENDER_URL``); the page endpoint is its
    sibling, the trailing ``/render`` replaced with ``/page``. Empty: nothing is rendered on the server, the
    islands mount in the browser. ``secret`` (``MARINER_RENDER_SECRET``) goes as ``Authorization: Bearer``,
    ``timeout`` (``MARINER_RENDER_TIMEOUT``) in seconds, ``base`` (``MARINER_BASE``) is the page base of the
    apps' routes, ``proxy`` (``MARINER_PROXY``) says Mariner is in front of every request (it renders the page
    itself). ``forward_cookies``: the cookies of the forwarded ``Cookie`` header (``None``: all of them).
    """

    url: str = ""
    secret: str = ""
    timeout: float = DEFAULT_TIMEOUT
    base: str = ""
    proxy: bool = False
    forward_headers: Tuple[str, ...] = DEFAULT_FORWARD_HEADERS
    forward_cookies: Optional[Tuple[str, ...]] = None

    @classmethod
    def from_env(cls, environ: Optional[Mapping[str, str]] = None, **overrides: object) -> "MarinerConfig":
        """The settings the environment gives (``os.environ`` by default), with ``overrides`` on top."""
        env = os.environ if environ is None else environ
        config = cls(
            url=env.get("MARINER_RENDER_URL", "").strip(),
            secret=env.get("MARINER_RENDER_SECRET", "").strip(),
            timeout=_seconds(env.get("MARINER_RENDER_TIMEOUT")),
            base=env.get("MARINER_BASE", "").strip(),
            proxy=env.get("MARINER_PROXY", "").strip().lower() in _TRUE,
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
