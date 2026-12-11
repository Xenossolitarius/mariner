"""Jinja2 globals: ``mariner_island()`` and ``mariner_cargo()`` (FastAPI's and Flask's templates, Django's Jinja2
backend)."""

from __future__ import annotations

from typing import Any, Mapping, Optional

from markupsafe import Markup

from .html import cargo_html, island_html


def mariner_island(name: str, props: Optional[Mapping[str, Any]] = None, **options: Any) -> Markup:
    """``{{ mariner_island('cart', {'count': 2}, fallback='<p>Loading…</p>', id='cart') }}``: an ``ssr`` island
    (``ssr=False`` for a client-only one), its props JSON in the attribute, HTML-escaped; the fallback is HTML,
    written as it is."""
    return Markup(island_html(name, props, **options))


def mariner_cargo(app: str, data: Any, nonce: Optional[str] = None) -> Markup:
    """``{{ mariner_cargo('cart', cargo, nonce=csp_nonce) }}``: the app's cargo for this page view, the script its
    browser code (and the render service) read first."""
    return Markup(cargo_html(app, data, nonce))


def install(environment: Any) -> Any:
    """Adds both globals to a Jinja2 ``Environment`` (``templates.env``, ``app.jinja_env``) and returns it."""
    environment.globals["mariner_island"] = mariner_island
    environment.globals["mariner_cargo"] = mariner_cargo
    return environment
