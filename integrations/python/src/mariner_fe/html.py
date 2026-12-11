"""The island tag and the cargo script, escaped as the Islands guide says for server templates."""

from __future__ import annotations

import json
import re
from typing import Any, Mapping, Optional

_NAME = re.compile(r"^[A-Za-z_:][A-Za-z0-9_:.-]*$")
#: Attributes the helper writes from its own arguments
_OWN = {"ssr", "name", "props", "id", "src", "loading", "timeout"}


def escape_html(value: object) -> str:
    """``&``, ``<``, ``>``, ``"`` and ``'`` as character references: an attribute value or text."""
    return (
        str(value)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&#39;")
    )


def _json(value: Any) -> str:
    """JSON as the render service writes it: non-ASCII as it is, U+2028 and U+2029 as JSON's escapes."""
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return text.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def props_json(props: Mapping[str, Any]) -> str:
    """An island's props as JSON text: an object of names and values."""
    if not isinstance(props, Mapping):
        raise TypeError("Mariner: an island's props are names and values (a mapping)")
    return _json(dict(props))


def island_html(
    name: str,
    props: Optional[Mapping[str, Any]] = None,
    *,
    fallback: str = "",
    id: Optional[str] = None,
    loading: Optional[str] = None,
    timeout: Optional[int] = None,
    src: Optional[str] = None,
    ssr: bool = True,
    attributes: Optional[Mapping[str, object]] = None,
) -> str:
    """``<mariner-island ssr name="…" props="…">fallback</mariner-island>``.

    ``ssr`` comes first (``ssr=False``: a client-only island, no ``ssr``); the props are JSON in the attribute,
    HTML-escaped; the fallback is HTML the template made, written as it is. ``attributes``: more attributes,
    ``True`` (or ``""``) writes the name alone, ``False`` and ``None`` nothing.
    """
    parts = ["<mariner-island"]
    if ssr:
        parts.append(" ssr")
    parts.append(f' name="{escape_html(name)}"')
    if props is not None:
        parts.append(f' props="{escape_html(props_json(props))}"')
    for attribute, value in (("id", id), ("src", src), ("loading", loading), ("timeout", timeout)):
        if value is not None and value != "":
            parts.append(f' {attribute}="{escape_html(value)}"')
    for attribute, value in (attributes or {}).items():
        attribute = str(attribute)
        if not _NAME.match(attribute):
            raise ValueError(f'Mariner: "{attribute}" is no attribute name')
        if attribute.lower() in _OWN or value is None or value is False:
            continue
        parts.append(f" {attribute}" if value is True or value == "" else f' {attribute}="{escape_html(value)}"')
    parts.append(">")
    parts.append(str(fallback))
    parts.append("</mariner-island>")
    return "".join(parts)


def cargo_html(app: str, data: Any, nonce: Optional[str] = None) -> str:
    """``<script type="application/json" data-mariner="cargo" data-app="…">`` with the app's cargo for this page
    view, as Mariner's ``embeddedCargo`` writes it: the JSON not HTML-escaped, ``<`` (and U+2028, U+2029) as JSON
    escapes; the app's name and the nonce attribute-escaped."""
    text = _json(data).replace("<", "\\u003c")
    nonce_attribute = f' nonce="{escape_html(nonce)}"' if nonce else ""
    return (
        f'<script type="application/json" data-mariner="cargo" data-app="{escape_html(app)}"{nonce_attribute}>'
        f"{text}</script>"
    )
