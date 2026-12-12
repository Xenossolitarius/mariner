"""The core both middlewares use, against the fake page endpoint."""

import asyncio
import importlib.util
import json
import logging
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from conftest import PAGE, REDIRECT_PAGE, SECRET, echo_of

from mariner_fe import FORM_JSON, FORM_PIPE, MarinerConfig, MarinerPages, PageEndpointError, aio, cargo_html, island_html
from mariner_fe.page import _recoder, is_page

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


def pages(render_url, http="default", **settings):
    """The core with these settings; ``http`` the ASGI path's client: the package's default (the ``asgi`` extra's when
    installed, else threads) or ``threads``."""
    config = MarinerConfig(**{"url": render_url, "secret": SECRET, **settings})
    return MarinerPages(config, async_client=aio.ThreadPageClient(config) if http == "threads" else None)


def values(headers, name):
    return [value for key, value in headers if key.lower() == name.lower()]


#: The tests that hold for both forms run once with each
FORMS = pytest.mark.parametrize("form", [FORM_PIPE, FORM_JSON])
#: The ASGI path's tests run with the package's default client (the `asgi` extra's when installed) and the thread path
HTTP = pytest.mark.parametrize("http", ["default", "threads"])
#: Whether the `asgi` extra is installed
EXTRA = importlib.util.find_spec("aiohttp") is not None


@FORMS
def test_the_answer_is_applied(render_url, form):
    body, headers = pages(render_url, form=form).render(PAGE.encode(), PAGE_HEADERS, url=URL, request_headers=REQUEST)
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


@FORMS
def test_what_the_call_sends(render_url, form):
    page_headers = [*PAGE_HEADERS, ("Content-Security-Policy", "script-src 'nonce-r4nd0m' 'strict-dynamic'")]
    body, headers = pages(render_url, base="/shop", form=form).render(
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


@FORMS
def test_forwarded_headers_and_cookies_are_configurable(render_url, form):
    body, _ = pages(
        render_url, forward_headers=("cookie", "x-private"), forward_cookies=("mariner_release",), form=form
    ).render(PAGE.encode(), PAGE_HEADERS, url=URL, request_headers=REQUEST)
    assert echo_of(body.decode())["request"]["headers"] == {"cookie": "mariner_release=cart@v2", "x-private": "not forwarded"}


@FORMS
def test_props_and_cargo_read_back_as_written(render_url, form):
    props = {"title": 'Fish "&" <Chips>', "quote": "it's", "end": "</script>", "line": "a b c", "text": "é 日本 🚢"}
    cargo = {"note": "</script><!--", "line": " ", "text": "ñ"}
    page = (
        "<html><head></head><body>"
        + island_html("cart", props, fallback="<p>…</p>", id="cart-1")
        + cargo_html("cart", cargo)
        + "</body></html>"
    )
    body, _ = pages(render_url, form=form).render(page.encode(), PAGE_HEADERS, url=URL, request_headers={})
    echo = echo_of(body.decode())
    assert echo["islands"] == [{"app": "cart", "id": "cart-1", "props": props}]
    assert echo["cargo"] == {"cart": cargo}


@FORMS
def test_an_island_that_fails_is_logged_once(render_url, form, caplog):
    page = "<html><head></head><body>" + island_html("broken-cart", fallback="fb") + island_html("cart") + "</body></html>"
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        body, _ = pages(render_url, form=form).render(page.encode(), PAGE_HEADERS, url=URL, request_headers={})
    assert '<mariner-island name="broken-cart">fb</mariner-island>' in body.decode()
    assert [record.getMessage() for record in caplog.records] == [
        "Mariner: islands left to the browser: broken-cart: fixture: broken-cart failed"
    ]


@FORMS
def test_a_page_with_no_island_is_not_sent(form):
    class Refuses:
        def pipe(self, call):
            raise AssertionError("no call expected")

        def post(self, payload):
            raise AssertionError("no call expected")

    page = b"<html><body><p>No islands</p></body></html>"
    out = MarinerPages(MarinerConfig(url="http://127.0.0.1:1/_mariner/render", form=form), client=Refuses()).render(
        page, PAGE_HEADERS, url=URL, request_headers={}
    )
    assert out == (page, PAGE_HEADERS)


@FORMS
def test_client_only_islands_come_back_as_sent(render_url, form):
    page = ("<html><body>" + island_html("cart", ssr=False) + "</body></html>").encode()
    body, headers = pages(render_url, form=form).render(page, PAGE_HEADERS, url=URL, request_headers={})
    assert body == page
    assert values(headers, "cache-control") == ["private, max-age=60"]


def test_proxy_mode():
    class Refuses:
        def pipe(self, call):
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
    redirecting = MarinerPages(MarinerConfig(island_redirects=True))
    assert redirecting.for_proxy(PAGE_HEADERS) == [*PAGE_HEADERS, ("Mariner-Island-Redirects", "1")]
    own = [*PAGE_HEADERS, ("Mariner-Island-Redirects", "0")]
    assert redirecting.for_proxy(own) == own
    assert redirecting.for_proxy([("Content-Type", "application/json")]) == [("Content-Type", "application/json")]


def piped(core, path, page):
    """The page through `pipe` (`wsgi`) or `pipe_async`, its parts joined."""
    headers = [*PAGE_HEADERS, ("ETag", '"page"'), ("X-Own", "kept")]
    if path == "wsgi":
        out = core.pipe(page.encode(), headers, url=URL, request_headers=REQUEST)
        return out, b"".join(out)

    async def read():
        out = await core.pipe_async(page.encode(), headers, url=URL, request_headers=REQUEST)
        return out, b"".join([part async for part, _ in out.parts_async()])

    return asyncio.run(read())


@pytest.mark.parametrize("path", ["wsgi", "asgi", "asgi-threads"])
@FORMS
def test_an_islands_redirect_is_the_pages(render_url, form, path, caplog):
    http = "threads" if path == "asgi-threads" else "default"
    on, off, streamed = (
        pages(render_url, http, form=form, island_redirects=True),
        pages(render_url, http, form=form),
        pages(render_url, http, stream="in-order", island_redirects=True),
    )
    for core in (on, off, streamed):
        core.async_client  # made now: without the extra, its one warning now
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        page, body = piped(on, path, REDIRECT_PAGE)
        assert page.status == 302 and body == b"" and caplog.records == []
        # The page's headers but those of its body, the answer's cookies after its own
        assert sorted(page.headers) == [
            ("Cache-Control", "no-store"),
            ("Content-Length", "0"),
            ("Location", "/login?next=1"),
            ("Set-Cookie", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"),
            ("Set-Cookie", "session=abc; Path=/"),
            ("Vary", "Accept-Encoding"),
            ("X-Own", "kept"),
        ]
        assert values(page.headers, "set-cookie")[0] == "session=abc; Path=/"
        # No island redirected: the page
        page, body = piped(on, path, PAGE)
        assert page.status == 200 and b'<fixture-render app="cart">' in body and caplog.records == []
        # Not asked for: the page, the island left to the browser
        page, body = piped(off, path, REDIRECT_PAGE)
        assert page.status == 200 and values(page.headers, "location") == []
        assert b'<mariner-island name="redirect-login"' in body and b'<fixture-render app="cart">' in body
        assert len(caplog.records) == 1 and "redirect-login" in caplog.records[0].getMessage()
        # Streamed: the status has left
        page, body = piped(streamed, path, REDIRECT_PAGE)
        assert page.status == 200 and b'<mariner-island name="redirect-login"' in body


@FORMS
def test_a_page_read_whole_has_no_redirect(render_url, form):
    # `render` gives no status: the page
    core = pages(render_url, form=form, island_redirects=True)
    for body, headers in (
        core.render(REDIRECT_PAGE.encode(), PAGE_HEADERS, url=URL, request_headers={}),
        asyncio.run(core.render_async(REDIRECT_PAGE.encode(), PAGE_HEADERS, url=URL, request_headers={})),
    ):
        assert b'<fixture-render app="cart">' in body
        assert values(headers, "location") == [] and values(headers, "content-length") == [str(len(body))]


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


@pytest.fixture
def not_a_page():
    """A page endpoint answering every call 200 with JSON."""

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_POST(self) -> None:
            self.rfile.read(int(self.headers["Content-Length"]))
            body = json.dumps({"html": "<p>JSON</p>"}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}/mariner/_mariner/render"
    server.shutdown()
    server.server_close()


@pytest.mark.parametrize("path", ["wsgi", "asgi"])
@pytest.mark.parametrize(
    "case",
    ["no url", "not render", "network", "timeout", "status", "streamed status", "secret", "not a page", "base", "charset"],
)
def test_failures_leave_the_page_to_the_browser(render_url, not_a_page, case, path, caplog):
    settings = {"url": render_url, "secret": SECRET}
    marker = ""
    content_type = "text/html; charset=utf-8"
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
    elif case == "streamed status":
        settings["stream"] = "in-order"
        marker = "<!-- fixture:status=500 -->"
    elif case == "secret":
        settings["secret"] = "wrong"
    elif case == "not a page":
        settings["url"] = not_a_page
    elif case == "base":
        settings["base"] = "shop"
    elif case == "charset":
        content_type = "text/html; charset=x-not-a-charset"
    page = (
        "<html><head></head><body>" + marker + island_html("cart", {"n": 1}, fallback="<p>fb</p>")
        + island_html("cart", ssr=False) + "</body></html>"
    ).encode()
    headers = [("Content-Type", content_type), ("Content-Length", str(len(page))), *PAGE_HEADERS[2:]]
    core = MarinerPages(MarinerConfig(**settings))
    core.async_client  # made before the clock starts
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        started = time.monotonic()
        if path == "wsgi":
            body, out = core.render(page, headers, url=URL, request_headers=REQUEST)
        else:
            body, out = asyncio.run(core.render_async(page, headers, url=URL, request_headers=REQUEST))
    assert body == page.replace(b"<mariner-island ssr ", b"<mariner-island ")
    assert out == [*headers[:1], *headers[2:], ("Content-Length", str(len(body)))]
    assert len(caplog.records) == 1
    message = caplog.records[0].getMessage()
    assert message.startswith("Mariner: the page endpoint failed, the page's islands render in the browser: ")
    if case == "timeout":
        assert "within 0.3 s" in message and time.monotonic() - started < 1.2
    if case == "not a page":
        assert "not a page (Content-Type: application/json)" in message
    if case == "streamed status":
        assert "answered 500: fixture: status 500" in message


@pytest.mark.parametrize(
    "case",
    ["no url", "not render", "network", "timeout", "status", "secret", "bad json", "bad answer", "base"],
)
def test_failures_in_the_json_form_leave_the_page_to_the_browser(render_url, case, caplog):
    settings = {"url": render_url, "secret": SECRET, "form": "json"}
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


def test_the_timeout_is_for_the_first_byte(render_url, caplog):
    # The first part comes at once, the rest 800 ms later: past the timeout, still the whole page
    page = (PAGE.replace("<body>", "<body><!-- fixture:pause=800 -->")).encode()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        body, headers = pages(render_url, timeout=0.3).render(page, PAGE_HEADERS, url=URL, request_headers={})
    assert b"<fixture-render" in body and body.endswith(b"</body></html>")
    assert values(headers, "content-length") == [str(len(body))]
    assert caplog.records == []


@pytest.mark.parametrize("mode", ["in-order", "any-order"])
def test_a_streamed_page_goes_part_by_part(render_url, mode, caplog):
    page = (PAGE.replace("<body>", "<body><!-- fixture:pause=500 -->")).encode()
    core = pages(render_url, stream=mode)
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        started = time.monotonic()
        piped = core.pipe(page, PAGE_HEADERS, url=URL, request_headers={"cookie": "session=abc"})
        arrived = []
        for part in piped:
            arrived.append((part, time.monotonic() - started))
    # The page before its island at once, the rest after the fake's pause
    assert len(arrived) == 2 and arrived[0][1] < 0.4 <= 0.45 < arrived[1][1]
    assert b"<fixture-render" in arrived[1][0]
    assert echo_of(b"".join(part for part, _ in arrived).decode())["stream"] == mode
    assert values(piped.headers, "cache-control") == ["no-store, private"]
    assert values(piped.headers, "x-accel-buffering") == ["no"]
    assert values(piped.headers, "set-cookie") == ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]
    assert values(piped.headers, "content-length") == []
    assert caplog.records == []


def test_an_answer_that_breaks_off(render_url, caplog):
    page = (PAGE.replace("<body>", "<body><!-- fixture:cut -->")).encode()
    for mode in ("buffered", "in-order"):
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="mariner_fe"):
            body, _ = pages(render_url, stream=mode).render(page, PAGE_HEADERS, url=URL, request_headers={})
        # The page as far as it came (before its island), one warning
        assert body.startswith(b"<!doctype html>") and b"<mariner-island" not in body
        assert [record.getMessage().split(":")[1] for record in caplog.records] == [" the page endpoint's answer broke off, the page is cut short"]
        # Iterated (a server sending it): the first part, then the error
        piped = pages(render_url, stream=mode).pipe(page, PAGE_HEADERS, url=URL, request_headers={})
        parts = iter(piped)
        assert next(parts) == body
        with pytest.raises(PageEndpointError):
            next(parts)


def test_a_latin_1_page_goes_in_utf_8_and_comes_back_in_latin_1(render_url):
    props = {"name": "Žuta é 漢"}
    page = ("<html><head></head><body><p>é</p>" + island_html("cart", props) + "</body></html>").encode("latin-1", "xmlcharrefreplace")
    headers = [("Content-Type", "text/html; charset=ISO-8859-1")]
    body, out = pages(render_url).render(page, headers, url=URL, request_headers={})
    # The fake read the props whole; its HTML back in Latin-1, what Latin-1 lacks as references
    assert b"<p>\xe9</p>" in body
    assert b'<fixture-render app="cart">{&quot;name&quot;:&quot;&#381;uta \xe9 &#28450;&quot;}</fixture-render>' in body
    assert values(out, "content-type") == ["text/html; charset=ISO-8859-1"]
    assert values(out, "content-length") == [str(len(body))]


def test_the_answer_is_written_back_part_by_part():
    recode = _recoder("latin-1")
    # é is two bytes in UTF-8, 漢 three: each split between two parts
    assert recode(b"\xc3", False) == b""
    assert recode(b"\xa9 \xe6\xbc", False) == b"\xe9 "
    assert recode(b"\xa2 \xc3\xbc", False) == b"&#28450; \xfc"
    assert recode(b"a\xc3", False) == b"a"
    assert recode(b"", True) == b"&#65533;"


@HTTP
@FORMS
def test_the_async_path_has_the_whole_timeout(render_url, form, http, caplog):
    page = (PAGE + "<!-- fixture:delay=1500 -->").encode()
    core = pages(render_url, http, timeout=0.3, form=form)
    core.async_client  # made before the clock starts
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        started = time.monotonic()
        body, _ = asyncio.run(core.render_async(page, PAGE_HEADERS, url=URL, request_headers={}))
    assert b"<mariner-island ssr " not in body and time.monotonic() - started < 1.2
    assert "within 0.3 s" in caplog.records[0].getMessage()


@HTTP
@FORMS
def test_the_async_path_renders(render_url, form, http):
    body, headers = asyncio.run(
        pages(render_url, http, form=form).render_async(PAGE.encode(), PAGE_HEADERS, url=URL, request_headers={})
    )
    assert b"<fixture-render" in body
    assert values(headers, "content-length") == [str(len(body))]


@HTTP
def test_the_async_path_has_the_answers_headers(render_url, http):
    body, headers = asyncio.run(
        pages(render_url, http, base="/shop").render_async(PAGE.encode(), PAGE_HEADERS, url=URL, request_headers=REQUEST)
    )
    echo = echo_of(body.decode())
    assert echo["request"]["headers"]["cookie"] == REQUEST["cookie"] and echo["base"] == "/shop"
    assert echo["authorization"] == f"Bearer {SECRET}"
    assert values(headers, "cache-control") == ["no-store, private"]
    assert values(headers, "vary") == ["Accept-Encoding, Cookie"]
    assert values(headers, "set-cookie") == ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]


@HTTP
def test_the_async_path_ends_a_buffered_answer_with_its_last_bytes(render_url, http):
    async def parts():
        piped = await pages(render_url, http).pipe_async(PAGE.encode(), PAGE_HEADERS, url=URL, request_headers={})
        return piped, [(part, last) async for part, last in piped.parts_async()]

    piped, arrived = asyncio.run(parts())
    # The answer's Content-Length read: its last bytes say so (no empty message after them)
    assert [last for _, last in arrived] == [False] * (len(arrived) - 1) + [True] and all(part for part, _ in arrived)
    body = b"".join(part for part, _ in arrived)
    assert b"<fixture-render" in body and values(piped.headers, "content-length") == [str(len(body))]


@HTTP
@pytest.mark.parametrize("mode", ["in-order", "any-order"])
def test_the_async_path_streams(render_url, mode, http, caplog):
    page = (PAGE.replace("<body>", "<body><!-- fixture:pause=500 -->")).encode()
    core = pages(render_url, http, timeout=0.3, stream=mode)
    core.async_client

    async def parts():
        started = time.monotonic()
        piped = await core.pipe_async(page, PAGE_HEADERS, url=URL, request_headers={})
        return piped, [(part, last, time.monotonic() - started) async for part, last in piped.parts_async()]

    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        piped, arrived = asyncio.run(parts())
    # The page before its island at once, the rest after the fake's pause (past the timeout: it bounds the first byte)
    assert [last for _, last, _ in arrived][-1] is True
    assert arrived[0][2] < 0.4 and b"<fixture-render" not in arrived[0][0]
    assert b"<fixture-render" in b"".join(part for part, _, _ in arrived)
    assert arrived[-1][2] >= 0.45
    assert echo_of(b"".join(part for part, _, _ in arrived).decode())["stream"] == mode
    assert values(piped.headers, "cache-control") == ["no-store, private"]
    assert values(piped.headers, "x-accel-buffering") == ["no"]
    assert values(piped.headers, "content-length") == []
    assert caplog.records == []


@HTTP
def test_the_async_path_breaks_off(render_url, http, caplog):
    page = (PAGE.replace("<body>", "<body><!-- fixture:cut -->")).encode()
    for mode in ("buffered", "in-order"):
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="mariner_fe"):
            body, _ = asyncio.run(pages(render_url, http, stream=mode).render_async(page, PAGE_HEADERS, url=URL, request_headers={}))
        # The page as far as it came (before its island), one warning
        assert body.startswith(b"<!doctype html>") and b"<mariner-island" not in body
        assert [record.getMessage().split(":")[1] for record in caplog.records] == [" the page endpoint's answer broke off, the page is cut short"]

        # Part by part (a server sending it): the first part, then the error
        async def parts():
            piped = await pages(render_url, http, stream=mode).pipe_async(page, PAGE_HEADERS, url=URL, request_headers={})
            arrived = []
            with pytest.raises(PageEndpointError):
                async for part, _ in piped.parts_async():
                    arrived.append(part)
            return arrived

        assert asyncio.run(parts()) == [body]


@HTTP
def test_the_async_path_writes_a_latin_1_page_back(render_url, http):
    page = ("<html><head></head><body><p>é</p>" + island_html("cart", {"name": "Žuta é 漢"}) + "</body></html>").encode("latin-1", "xmlcharrefreplace")
    headers = [("Content-Type", "text/html; charset=ISO-8859-1")]
    body, out = asyncio.run(pages(render_url, http, stream="in-order").render_async(page, headers, url=URL, request_headers={}))
    assert b"<p>\xe9</p>" in body
    assert b'<fixture-render app="cart">{&quot;name&quot;:&quot;&#381;uta \xe9 &#28450;&quot;}</fixture-render>' in body
    assert values(out, "content-length") == [str(len(body))]


def test_the_asgi_paths_client(render_url, monkeypatch, caplog):
    # With the extra its async client, else the thread path; a `client` given alone in threads, as before
    expected = "aiohttp" if EXTRA else "threads"
    assert pages(render_url).async_client.kind == expected
    assert MarinerPages(MarinerConfig(url=render_url), client=aio.PageClient(MarinerConfig(url=render_url))).async_client.kind == "threads"

    # Without the extra: the thread path, one warning for the process
    def missing(config):
        raise ImportError("No module named 'aiohttp'")

    monkeypatch.setattr(aio, "AiohttpPageClient", missing)
    monkeypatch.setattr(aio, "_WARNED", False)
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        kinds = [pages(render_url).async_client.kind for _ in range(3)]
    assert kinds == ["threads"] * 3
    assert [record.getMessage() for record in caplog.records] == [
        "Mariner: aiohttp is not installed (No module named 'aiohttp'); the ASGI middleware calls the page endpoint "
        "in worker threads. pip install 'mariner-fe[asgi]'"
    ]


@pytest.mark.skipif(not EXTRA, reason="the asgi extra is not installed")
@pytest.mark.parametrize("mode", ["buffered", "in-order", "any-order"])
def test_with_the_extra_no_wait_is_in_a_thread(render_url, mode, monkeypatch):
    page = (PAGE.replace("<body>", "<body><!-- fixture:pause=200 -->")).encode()

    def refused(*args, **kwargs):
        raise AssertionError("a wait in a worker thread")

    monkeypatch.setattr(asyncio, "to_thread", refused)
    body, _ = asyncio.run(pages(render_url, stream=mode).render_async(page, PAGE_HEADERS, url=URL, request_headers={}))
    assert b"<fixture-render" in body and body.endswith(b"</body></html>")


def test_the_page_url_is_the_render_urls_sibling():
    assert MarinerConfig(url="http://m:4000/mfe/_mariner/render").page_url == "http://m:4000/mfe/_mariner/page"
    assert MarinerConfig(url="http://m:4000/_mariner/render/").page_url == "http://m:4000/_mariner/page"
    assert MarinerConfig(url="http://m:4000/_mariner/other").page_url is None
    assert MarinerConfig(url="").page_url is None


def test_the_page_form(caplog):
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        assert MarinerConfig.from_env({}).form == "pipe"
        assert MarinerConfig.from_env({"MARINER_PAGE_FORM": "pipe"}).form == "pipe"
        assert MarinerConfig.from_env({"MARINER_PAGE_FORM": " JSON "}).form == "json"
        assert caplog.records == []
        # Anything else: the pipe, warned once
        config = MarinerConfig.from_env({"MARINER_PAGE_FORM": "xml"})
    assert config.form == "pipe" and MarinerPages(config).form == "pipe"
    assert [record.getMessage() for record in caplog.records] == [
        "Mariner: MARINER_PAGE_FORM=xml is neither pipe nor json; the pipe is used"
    ]
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        assert MarinerPages(MarinerConfig(form="xml")).form == "pipe"
        assert MarinerPages(MarinerConfig(form="json")).form == "json"
    assert [record.getMessage() for record in caplog.records] == [
        "Mariner: the page form 'xml' is neither pipe nor json; the pipe is used"
    ]


@pytest.mark.parametrize("mode", ["in-order", "any-order"])
def test_the_json_form_with_a_streamed_mode_warns_once_and_buffers(render_url, mode, caplog):
    page = (PAGE.replace("<body>", "<body><!-- fixture:pause=500 -->")).encode()
    environ = {
        "MARINER_RENDER_URL": render_url,
        "MARINER_RENDER_SECRET": SECRET,
        "MARINER_STREAM": mode,
        "MARINER_PAGE_FORM": "json",
    }
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        core = MarinerPages(MarinerConfig.from_env(environ))
        assert core.form == "json" and core.config.stream == mode
        for _ in range(2):
            piped = core.pipe(page, PAGE_HEADERS, url=URL, request_headers={})
            parts = list(piped)
            # One part, the page whole: the JSON form's answer (no stream sent, the fake's pause the pipe's only)
            assert len(parts) == 1 and b"<fixture-render" in parts[0] and parts[0].endswith(b"</body></html>")
            assert "stream" not in echo_of(parts[0].decode())
            assert values(piped.headers, "content-length") == [str(len(parts[0]))]
            assert values(piped.headers, "x-accel-buffering") == []
    assert [record.getMessage() for record in caplog.records] == [
        f"Mariner: the JSON form is buffered only; MARINER_STREAM={mode} is ignored"
    ]


def test_the_environment():
    config = MarinerConfig.from_env(
        {
            "MARINER_RENDER_URL": " http://m/_mariner/render ",
            "MARINER_RENDER_SECRET": "s",
            "MARINER_RENDER_TIMEOUT": "2.5",
            "MARINER_BASE": "/shop",
            "MARINER_STREAM": "in-order",
            "MARINER_PROXY": "true",
            "MARINER_ISLAND_REDIRECTS": " Yes ",
        }
    )
    assert config == MarinerConfig(
        url="http://m/_mariner/render",
        secret="s",
        timeout=2.5,
        base="/shop",
        stream="in-order",
        proxy=True,
        island_redirects=True,
    )
    for value in ("", "0", "false", "off"):
        assert MarinerConfig.from_env({"MARINER_ISLAND_REDIRECTS": value}).island_redirects is False
    assert MarinerConfig.from_env({}).island_redirects is False
    for value, mode in [("", "buffered"), ("false", "buffered"), ("ANY-ORDER", "any-order"), ("stream", "any-order"), ("1", "any-order"), ("in-order", "in-order")]:
        assert MarinerConfig.from_env({"MARINER_STREAM": value}).stream == mode
    assert MarinerConfig.from_env({"MARINER_RENDER_TIMEOUT": "soon"}).timeout == 1.5
    assert MarinerConfig.from_env({}, forward_headers=["Cookie"]).forward_headers == ("cookie",)
