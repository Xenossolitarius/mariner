"""Django's Jinja2 backend: ``"OPTIONS": {"environment": "mariner_fe.django.environment"}`` in ``TEMPLATES``."""

from __future__ import annotations

from typing import Any

from .jinja import install


def environment(**options: Any) -> Any:
    """A Jinja2 ``Environment`` with ``mariner_island()`` and ``mariner_cargo()``."""
    from jinja2 import Environment

    return install(Environment(**options))
