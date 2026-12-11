"""The core both middlewares use, against the fake page endpoint."""

import asyncio
import logging
import socket

import pytest
from conftest import PAGE, SECRET, echo_of

from mariner_fe import MarinerConfig, MarinerPages, cargo_html, island_html
from mariner_fe.page import is_page

URL = "https://shop.example/product/1?color=red"
REQUEST = {
    "cookie": "session=abc; mariner_release=cart@v2; theme=dark",
    "accept-language": "hr, en;q=0.8",
    "user-agent": "pytest",
    "mariner-release": "cart@v2",
    "x-private": "not forwarded",
}
PAGE_HEADERS = [
    ("Content-Type", "text/html; charset=utf-8"),
    ("Content-Length", str(len(PAGE.encode()))),
    ("Cache-Control", "private, max-age=60"),
    ("Vary", "Accept-Encoding"),
    ("Set-Cookie", "session=abc; Path=/"),
]


def pages(render_url, **settings):
    return MarinerPages(MarinerConfig(**{"url": render_url, "secret": SECRET, **settings}))


def values(headers, name):
    return [value for key, value in headers if key.lower() == name.lower()]


def test_the_answer_is_applied(render_url):
    body, headers = pages(render_url).render(PAGE.encode(), PAGE_HEADERS, url=URL, request_headers=REQUEST)
    html = body.decode()
    assert '<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" src="/fixture/cart/navigator.js">' in html
    assert '<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>' in html
    assert html.index('data-mariner-css="cart"') < html.index("</head>")
    # The request had no seed: the fake drew one
    assert values(headers, "cache-control") == ["no-store, private"]
    assert values(headers, "vary") == ["Accept-Encoding, Cookie"]
    assert values(headers, "set-cookie") == ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]
    assert values(headers, "content-length") == [str(len(body))]
    assert values(headers, "content-type") == ["text/html; charset=utf-8"]


def test_what_the_call_sends(render_url):
    page_headers = [*PAGE_HEADERS, ("Content-Security-Policy", "script-src 'nonce-r4nd0m' 'strict-dynamic'")]
    body, headers = pages(render_url, base="/shop").render(
        PAGE.encode(), page_headers, url=URL, request_headers={**REQUEST, "cookie": REQUEST["cookie"] + "; mariner_seed=s1"}
    )
    echo = echo_of(body.decode())
    assert echo["request"] == {
        "url": URL,
        "headers": {
            "cookie": "session=abc; mariner_release=cart@v2; theme=dark; mariner_seed=s1",
            "mariner-release": "cart@v2",
            "accept-language": "hr, en;q=0.8",
            "user-agent": "pytest",
        },
    }
    assert echo["headers"] == {
        "cache-control": "private, max-age=60",
        "content-security-policy": "script-src 'nonce-r4nd0m' 'strict-dynamic'",
        "vary": "Accept-Encoding",
    }
    assert echo["base"] == "/shop"
    assert echo["authorization"] == f"Bearer {SECRET}"
    assert 'id="fixture-echo" nonce="r4nd0m"' in body.decode()
    # A returning visitor: no cookie drawn, the page's private kept
    assert values(headers, "cache-control") == ["no-cache, private"]
    assert values(headers, "set-cookie") == ["session=abc; Path=/"]


def test_forwarded_headers_and_cookies_are_configurable(render_url):
    body, _ = pages(render_url, forward_headers=("cookie", "x-private"), forward_cookies=("mariner_release",)).render(
        PAGE.encode(), PAGE_HEADERS, url=URL, request_headers=REQUEST
    )
    assert echo_of(body.decode())["request"]["headers"] == {"cookie": "mariner_release=cart@v2", "x-private": "not forwarded"}


def test_props_and_cargo_read_back_as_written(render_url):
    props = {"title": 'Fish "&" <Chips>', "quote": "it's", "end": "</script>", "line": "a b c", "text": "é 日本 🚢"}
    cargo = {"note": "</script><!--", "line": " ", "text": "ñ"}
    page = (
        "<html><head></head><body>"
        + island_html("cart", props, fallback="<p>…</p>", id="cart-1")
        + cargo_html("cart", cargo)
        + "</body></html>"
    )
    body, _ = pages(render_url).render(page.encode(), PAGE_HEADERS, url=URL, request_headers={})
    echo = echo_of(body.decode())
    assert echo["islands"] == [{"app": "cart", "id": "cart-1", "props": props}]
    assert echo["cargo"] == {"cart": cargo}


def test_an_island_that_fails_is_logged_once(render_url, caplog):
    page = "<html><head></head><body>" + island_html("broken-cart", fallback="fb") + island_html("cart") + "</body></html>"
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        body, _ = pages(render_url).render(page.encode(), PAGE_HEADERS, url=URL, request_headers={})
    assert '<mariner-island name="broken-cart">fb</mariner-island>' in body.decode()
    assert [record.getMessage() for record in caplog.records] == [
        "Mariner: islands left to the browser: broken-cart: fixture: broken-cart failed"
    ]


def test_a_page_with_no_island_is_not_sent():
    class Refuses:
        def post(self, payload):
            raise AssertionError("no call expected")

    page = b"<html><body><p>No islands</p></body></html>"
    out = MarinerPages(MarinerConfig(url="http://127.0.0.1:1/_mariner/render"), client=Refuses()).render(
        page, PAGE_HEADERS, url=URL, request_headers={}
    )
    assert out == (page, PAGE_HEADERS)


def test_client_only_islands_come_back_as_sent(render_url):
    page = ("<html><body>" + island_html("cart", ssr=False) + "</body></html>").encode()
    body, headers = pages(render_url).render(page, PAGE_HEADERS, url=URL, request_headers={})
    assert body == page
    assert values(headers, "cache-control") == ["private, max-age=60"]


def test_proxy_mode():
    class Refuses:
        def post(self, payload):
            raise AssertionError("no call in proxy mode")

    core = MarinerPages(MarinerConfig(url="http://127.0.0.1:1/_mariner/render", base="/shop"), client=Refuses())
    assert core.proxied({"mariner-proxy": "1"})
    assert not core.proxied({})
    assert core.for_proxy(PAGE_HEADERS) == [*PAGE_HEADERS, ("Mariner-Base", "/shop")]
    own = [*PAGE_HEADERS, ("Mariner-Base", "/own")]
    assert core.for_proxy(own) == own
    assert core.for_proxy([("Content-Type", "application/json")]) == [("Content-Type", "application/json")]
    assert MarinerPages(MarinerConfig(proxy=True)).proxied({})
    assert MarinerPages(MarinerConfig()).for_proxy(PAGE_HEADERS) == PAGE_HEADERS


def test_which_responses_are_pages():
    html = [("Content-Type", "text/html; charset=utf-8")]
    assert is_page("GET", 200, html)
    assert is_page("GET", 200, [])
    assert not is_page("HEAD", 200, html)
    assert not is_page("GET", 404, html)
    assert not is_page("GET", 200, [("Content-Type", "application/json")])
    assert not is_page("GET", 200, [*html, ("Content-Encoding", "gzip")])
    assert not is_page("GET", 200, [*html, ("Accept-Ranges", "bytes")])
    assert not is_page("GET", 200, [*html, ("Content-Disposition", "attachment; filename=a.html")])


def closed_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.mark.parametrize(
    "case",
    ["no url", "not render", "network", "timeout", "status", "secret", "bad json", "bad answer", "base"],
)
def test_failures_leave_the_page_to_the_browser(render_url, case, caplog):
    settings = {"url": render_url, "secret": SECRET}
    marker = ""
    if case == "no url":
        settings["url"] = ""
    elif case == "not render":
        settings["url"] = render_url[: -len("/render")] + "/other"
    elif case == "network":
        settings["url"] = f"http://127.0.0.1:{closed_port()}/mariner/_mariner/render"
    elif case == "timeout":
        settings["timeout"] = 0.3
        marker = "<!-- fixture:delay=1500 -->"
    elif case == "status":
        marker = "<!-- fixture:status=500 -->"
    elif case == "secret":
        settings["secret"] = "wrong"
    elif case == "bad json":
        marker = "<!-- fixture:bad-json -->"
    elif case == "bad answer":
        marker = "<!-- fixture:bad-answer -->"
    elif case == "base":
        settings["base"] = "shop"
    page = (
        "<html><head></head><body>" + marker + island_html("cart", {"n": 1}, fallback="<p>fb</p>")
        + island_html("cart", ssr=False) + "</body></html>"
    ).encode()
    headers = [*PAGE_HEADERS[:1], ("Content-Length", str(len(page))), *PAGE_HEADERS[2:]]
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        body, out = MarinerPages(MarinerConfig(**settings)).render(page, headers, url=URL, request_headers=REQUEST)
    assert body == page.replace(b"<mariner-island ssr ", b"<mariner-island ")
    assert out == [*headers[:1], *headers[2:], ("Content-Length", str(len(body)))]
    assert len(caplog.records) == 1
    assert caplog.records[0].getMessage().startswith("Mariner: the page endpoint failed, the page's islands render in the browser: ")


def test_the_async_path_has_the_whole_timeout(render_url, caplog):
    page = (PAGE + "<!-- fixture:delay=1500 -->").encode()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        body, _ = asyncio.run(
            pages(render_url, timeout=0.3).render_async(page, PAGE_HEADERS, url=URL, request_headers={})
        )
    assert b"<mariner-island ssr " not in body
    assert "within 0.3 s" in caplog.records[0].getMessage()


def test_the_async_path_renders(render_url):
    body, headers = asyncio.run(pages(render_url).render_async(PAGE.encode(), PAGE_HEADERS, url=URL, request_headers={}))
    assert b"<fixture-render" in body
    assert values(headers, "content-length") == [str(len(body))]


def test_the_page_url_is_the_render_urls_sibling():
    assert MarinerConfig(url="http://m:4000/mfe/_mariner/render").page_url == "http://m:4000/mfe/_mariner/page"
    assert MarinerConfig(url="http://m:4000/_mariner/render/").page_url == "http://m:4000/_mariner/page"
    assert MarinerConfig(url="http://m:4000/_mariner/other").page_url is None
    assert MarinerConfig(url="").page_url is None


def test_the_environment():
    config = MarinerConfig.from_env(
        {
            "MARINER_RENDER_URL": " http://m/_mariner/render ",
            "MARINER_RENDER_SECRET": "s",
            "MARINER_RENDER_TIMEOUT": "2.5",
            "MARINER_BASE": "/shop",
            "MARINER_PROXY": "true",
        }
    )
    assert config == MarinerConfig(url="http://m/_mariner/render", secret="s", timeout=2.5, base="/shop", proxy=True)
    assert MarinerConfig.from_env({"MARINER_RENDER_TIMEOUT": "soon"}).timeout == 1.5
    assert MarinerConfig.from_env({}, forward_headers=["Cookie"]).forward_headers == ("cookie",)
