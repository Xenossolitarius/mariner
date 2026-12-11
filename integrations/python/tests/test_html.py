import html
import json
import re

import pytest
from jinja2 import Environment

from mariner_fe import cargo_html, island_html
from mariner_fe.jinja import install

TRICKY = {
    "quote": 'say "hi"',
    "apostrophe": "it's",
    "tags": "<b>bold</b> & more",
    "script": "</script><script>alert(1)</script>",
    "separators": "line\u2028paragraph\u2029end",
    "unicode": "é 日本 🚢",
    "nested": {"list": [1, 2.5, True, None]},
}


def attribute(tag: str, name: str) -> str:
    match = re.search(rf' {name}="([^"]*)"', tag)
    assert match, f"no {name} attribute in {tag}"
    return match.group(1)


def test_the_tag_starts_with_ssr_and_its_name():
    assert island_html("cart", {"count": 2}, fallback="<p>Loading…</p>") == (
        '<mariner-island ssr name="cart" props="{&quot;count&quot;:2}"><p>Loading…</p></mariner-island>'
    )


def test_props_are_escaped_for_the_attribute_and_read_back():
    tag = island_html("cart", TRICKY)
    start = tag[: tag.index(">") + 1]
    assert "<" not in start[1:] and start.count('"') % 2 == 0
    value = attribute(start, "props")
    for raw in ("<", ">", '"', "'"):
        assert raw not in value
    text = html.unescape(value)
    assert "\\u2028" in text and "\\u2029" in text and "\u2028" not in text
    assert "é 日本 🚢" in text
    assert json.loads(text) == TRICKY


def test_options_and_attributes():
    tag = island_html(
        "cart",
        None,
        id="cart-1",
        loading="visible",
        timeout=3000,
        src="/mariner/cart/navigator.js",
        attributes={"class": 'a "b"', "data-flag": True, "hidden": False, "title": None, "name": "ignored"},
    )
    assert tag == (
        '<mariner-island ssr name="cart" id="cart-1" src="/mariner/cart/navigator.js" loading="visible" '
        'timeout="3000" class="a &quot;b&quot;" data-flag></mariner-island>'
    )


def test_a_client_only_island_has_no_ssr():
    assert island_html("cart", ssr=False) == '<mariner-island name="cart"></mariner-island>'


def test_the_name_is_escaped():
    assert 'name="a&quot;&gt;&lt;b"' in island_html('a"><b')


def test_refusals():
    with pytest.raises(TypeError):
        island_html("cart", [1, 2])  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        island_html("cart", attributes={"on click": "x"})
    with pytest.raises(ValueError):
        island_html("cart", {"n": float("nan")})


def test_cargo_as_embedded_cargo_writes_it():
    assert cargo_html("cart", {"items": ["a"]}) == (
        '<script type="application/json" data-mariner="cargo" data-app="cart">{"items":["a"]}</script>'
    )
    assert cargo_html("cart", None, nonce="abc") == (
        '<script type="application/json" data-mariner="cargo" data-app="cart" nonce="abc">null</script>'
    )


def test_cargo_never_ends_its_script_and_reads_back():
    script = cargo_html('a"b', TRICKY, nonce='n"<')
    assert script.startswith('<script type="application/json" data-mariner="cargo" data-app="a&quot;b" nonce="n&quot;&lt;">')
    text = script[script.index(">") + 1 : -len("</script>")]
    assert "<" not in text and "\u2028" not in text and "\u2029" not in text
    assert "\\u003c/script" in text and "&lt;" not in text
    assert "é 日本 🚢" in text
    assert json.loads(text) == TRICKY


def test_jinja_globals_are_not_escaped_again():
    env = install(Environment(autoescape=True))
    out = env.from_string(
        "{{ mariner_island('cart', props, fallback='<p>…</p>') }}{{ mariner_cargo('cart', cargo, nonce='n') }}"
    ).render(props={"title": "<Fish & Chips>"}, cargo={"tip": "</script>"})
    assert out == (
        '<mariner-island ssr name="cart" props="{&quot;title&quot;:&quot;&lt;Fish &amp; Chips&gt;&quot;}">'
        "<p>…</p></mariner-island>"
        '<script type="application/json" data-mariner="cargo" data-app="cart" nonce="n">{"tip":"\\u003c/script>"}</script>'
    )
